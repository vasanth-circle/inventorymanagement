import PurchaseOrder from '../models/PurchaseOrder.js';
import Item from '../models/Item.js';
import User from '../models/User.js';
import Transaction from '../models/Transaction.js';
import { sendResponse, sendError } from '../utils/standardResponse.js';
import { getNextSequenceValue } from '../utils/sequence.js';
import { tenantQuery } from '../utils/tenantQuery.js';
import Ledger from '../models/Ledger.js';
import Party from '../models/Party.js';
import { recalculatePartyBalance } from './salesOrderController.js';
import Setting from '../models/Setting.js';
import { isValidTransition } from '../utils/stateMachine.js';
import { sendNotification } from '../utils/notificationService.js';

const revertPurchaseOrder = async (orderId, partyId, tenantId, orderNumber) => {
    try {
        const transactions = await Transaction.find({ 
            reason: `PO ${orderNumber} Received`, 
            tenantId,
            type: 'inward'
        });

        for (const tx of transactions) {
            const itemDoc = await Item.findOne({ _id: tx.item, tenantId });
            if (itemDoc) {
                itemDoc.quantity = Math.max(0, (itemDoc.quantity || 0) - tx.quantity);
                itemDoc.damagedQuantity = Math.max(0, (itemDoc.damagedQuantity || 0) - (tx.damagedQuantity || 0));

                if (itemDoc.batches && tx.batchNumber) {
                    const batch = itemDoc.batches.find(b => b.batchNumber === tx.batchNumber && b._id?.toString() === tx.batchId?.toString());
                    if (batch) {
                        batch.quantity = Math.max(0, batch.quantity - tx.quantity);
                    }
                }
                await itemDoc.save();
            }
            await Transaction.deleteOne({ _id: tx._id });
        }

        await Ledger.deleteOne({ refId: orderId, refType: 'PurchaseOrder', tenantId });
        await recalculatePartyBalance(partyId, tenantId);
    } catch (error) {
        console.error('Error reverting PO:', error);
        throw error;
    }
};

// ─── Ledger helper (called after PO receipt/bill, does not change existing flow) ─
export const createPurchaseLedgerEntry = async ({ orderId, orderNumber, partyBillNumber, partyId, amount, tenantId, userId, billDate, orderDate }) => {
    try {
        const party = await Party.findById(partyId);
        if (!party) return;

        // Use party bill number as the ref number; fall back to PO number if not available
        const displayRef = partyBillNumber || orderNumber;

        await Ledger.findOneAndUpdate(
            { refId: orderId, refType: 'PurchaseOrder' },
            {
                $set: {
                    tenantId,
                    party: partyId,
                    date: billDate || orderDate || new Date(),
                    type: 'bill',
                    refNumber: displayRef,
                    description: `Bill from PO #${orderNumber}`,
                    debit: 0,
                    credit: amount,
                    createdBy: userId,
                }
            },
            { upsert: true, new: true }
        );

        // The recalculatePartyBalance function is always called right after this,
        // so we don't need to manually calculate the running balance here anymore.
    } catch (err) {
        console.error('createPurchaseLedgerEntry error:', err.message);
    }
};

// @desc    Get all purchase orders
// @route   GET /api/purchase-orders
// @access  Private
export const getPurchaseOrders = async (req, res, next) => {
    try {
        const { status = '', page = 1, limit = 10, from, to, search = '', sortBy = 'createdAt', sortOrder = 'desc', party } = req.query;
        const query = { ...tenantQuery(req) };

        if (status) {
            query.status = status;
        }

        if (party) {
            query.party = party;
        }

        if (from || to) {
            const dateQuery = {};
            if (from) dateQuery.$gte = new Date(from);
            if (to) {
                const toDate = new Date(to);
                toDate.setHours(23, 59, 59, 999);
                dateQuery.$lte = toDate;
            }
            query.$or = [
                { orderDate: dateQuery },
                { billDate: dateQuery },
                { createdAt: dateQuery }
            ];
        }

        if (search) {
            const partyMatch = await Party.find({
                $or: [
                    { name: { $regex: search, $options: 'i' } },
                    { companyName: { $regex: search, $options: 'i' } }
                ],
                ...tenantQuery(req)
            }).select('_id');
            const partyIds = partyMatch.map(v => v._id);

            // If query already has an $or from date filter, we use $and
            const searchOr = [
                { orderNumber: { $regex: search, $options: 'i' } },
                { partyBillNumber: { $regex: search, $options: 'i' } },
                { party: { $in: partyIds } }
            ];

            if (query.$or) {
                query.$and = [{ $or: query.$or }, { $or: searchOr }];
                delete query.$or;
            } else {
                query.$or = searchOr;
            }
        }

        const sortField = (sortBy === 'vendor' || sortBy === 'party') ? 'party' : sortBy;

        const orders = await PurchaseOrder.find(query)
            .populate('party', 'name companyName gstin address phone email')
            .populate('items.item', 'name sku barcode size brand unitType pcsPerBox sqFtPerPc')
            .populate({ path: 'user', model: User, select: 'name' })
            .sort({ [sortField]: sortOrder === 'asc' ? 1 : -1 })
            .limit(limit * 1)
            .skip((page - 1) * limit);

        const total = await PurchaseOrder.countDocuments(query);

        sendResponse(res, 200, {
            orders,
            totalPages: Math.ceil(total / limit),
            currentPage: Number(page),
            totalOrders: total
        }, 'Purchase orders fetched successfully');
    } catch (error) {
        next(error);
    }
};

// @desc    Get single purchase order
// @route   GET /api/purchase-orders/:id
// @access  Private
// @desc    Get single purchase order
// @route   GET /api/purchase-orders/:id
// @access  Private
export const getPurchaseOrder = async (req, res, next) => {
    try {
        const order = await PurchaseOrder.findOne({ _id: req.params.id, ...tenantQuery(req) })
            .populate('party')
            .populate('items.item', 'name sku barcode size brand unitType pcsPerBox sqFtPerPc')
            .populate({ path: 'user', model: User, select: 'name' });

        if (!order) {
            return sendError(res, 404, 'Purchase order not found');
        }
        sendResponse(res, 200, order, 'Purchase order fetched successfully');
    } catch (error) {
        next(error);
    }
};

// @desc    Create new purchase order
// @route   POST /api/purchase-orders
// @access  Private
export const createPurchaseOrder = async (req, res, next) => {
    try {
        const { party, vendor, items, orderDate, expectedDeliveryDate, notes, partyBillNumber, vendorBillNumber, billDate, taxRate, taxType, totalAmount, roundOffAmount } = req.body;
        const effectiveParty = party || vendor;
        const effectiveBillNumber = partyBillNumber || vendorBillNumber;

        if (!effectiveBillNumber) {
            return sendError(res, 400, 'Party Bill Number is required');
        }

        const existingPO = await PurchaseOrder.findOne({
            party: effectiveParty,
            partyBillNumber: effectiveBillNumber,
            ...tenantQuery(req)
        });

        if (existingPO) {
            return sendError(res, 400, `A Purchase Order with Party Bill Number '${effectiveBillNumber}' already exists for this party.`);
        }

        const setting = await Setting.findOne({ tenantId: req.tenantId });
        const isDirectInward = setting?.workflowConfig?.directPurchaseInward || false;
        const shouldReceive = isDirectInward && (totalAmount > 0);

        // Phase 3: Standardized Approval Workflows
        const APPROVAL_THRESHOLD = 10000;
        let initialApprovalStatus = 'not_required';
        let initialStatus = shouldReceive ? 'received' : 'draft';

        if (totalAmount > APPROVAL_THRESHOLD) {
            initialApprovalStatus = 'pending';
            initialStatus = 'draft'; // Force to draft if approval is needed
        }

        // Generate Order Number with retry logic
        let order;
        let retries = 0;
        while (!order && retries < 10) {
            const seq = await getNextSequenceValue('PO', req.tenantId);
            const orderNumber = `PO-${String(seq).padStart(5, '0')}`;
            
            try {
                order = await PurchaseOrder.create({
                    orderNumber,
                    party: effectiveParty,
                    partyBillNumber: effectiveBillNumber,
                    billDate,
                    items,
                    taxRate,
                    totalAmount: totalAmount || 0,
                    roundOffAmount: roundOffAmount || 0,
                    orderDate,
                    expectedDeliveryDate,
                    notes,
                    status: initialStatus,
                    approvalStatus: initialApprovalStatus,
                    user: req.user._id,
                    ...tenantQuery(req),
                });
            } catch (error) {
                if (error.code === 11000 && (error.message.includes('orderNumber') || (error.keyPattern && error.keyPattern.orderNumber))) {
                    retries++;
                    continue;
                }
                throw error;
            }
        }

        if (!order) {
            return sendError(res, 500, 'Failed to generate a unique order number after multiple attempts');
        }

        // Notify Admins if approval is needed
        if (initialApprovalStatus === 'pending') {
            await sendNotification({
                tenantId: req.tenantId,
                role: 'admin', // Send to all admins
                title: 'Purchase Order Approval Required',
                message: `PO #${order.orderNumber} for ₹${order.totalAmount} requires your approval.`,
                type: 'warning',
            });
        }

        if (shouldReceive && initialApprovalStatus !== 'pending') {
            for (const item of items) {
                const itemId = item.item?._id || item.item;
                const itemDoc = await Item.findOne({ _id: itemId, ...tenantQuery(req) });
                if (itemDoc) {
                    const recQty = parseFloat(item.quantity) || 0;
                    const dmgQty = 0; 
                    const batchNum = `PO-${order.orderNumber}`;
                    const rate = parseFloat(item.price) || itemDoc.price;

                    if (recQty > 0) {
                        const previousQuantity = itemDoc.quantity || 0;
                        itemDoc.quantity = (itemDoc.quantity || 0) + recQty;

                        if (!itemDoc.batches) itemDoc.batches = [];
                        let batch = itemDoc.batches.find(b => b.price === rate && b.batchNumber === batchNum);
                        
                        if (batch) {
                            batch.quantity += recQty;
                        } else {
                            itemDoc.batches.push({
                                batchNumber: batchNum,
                                quantity: recQty,
                                price: rate,
                                receivedDate: Date.now()
                            });
                            batch = itemDoc.batches[itemDoc.batches.length - 1];
                        }
                        itemDoc.purchasePrice = rate;
                        await itemDoc.save();

                        await Transaction.create({
                            item: itemId,
                            type: 'inward',
                            quantity: recQty,
                            damagedQuantity: dmgQty,
                            reason: `PO ${order.orderNumber} Received`,
                            user: req.user._id,
                            previousQuantity,
                            newQuantity: itemDoc.quantity,
                            batchId: batch._id,
                            batchNumber: batch.batchNumber,
                            ...tenantQuery(req),
                        });
                    }
                }
            }

            await createPurchaseLedgerEntry({
                orderId: order._id,
                orderNumber: order.orderNumber,
                partyBillNumber: order.partyBillNumber,
                partyId: order.party,
                amount: order.totalAmount,
                tenantId: req.tenantId,
                userId: req.user._id,
                billDate: order.billDate,
                orderDate: order.orderDate,
            });
            await recalculatePartyBalance(order.party, req.tenantId);
        }

        sendResponse(res, 201, order, 'Purchase order created successfully');
    } catch (error) {
        next(error);
    }
};

// @desc    Update purchase order
// @route   PUT /api/purchase-orders/:id
// @access  Private
export const updatePurchaseOrder = async (req, res, next) => {
    try {
        const order = await PurchaseOrder.findOne({ _id: req.params.id, ...tenantQuery(req) });
        if (!order) {
            return sendError(res, 404, 'Purchase order not found');
        }

        const setting = await Setting.findOne({ tenantId: req.tenantId });
        const isDirectInward = setting?.workflowConfig?.directPurchaseInward || false;

        const wasReceived = order.status === 'received' || order.status === 'billed';
        if (wasReceived) {
            await revertPurchaseOrder(order._id, order.party, req.tenantId, order.orderNumber);
        }

        const { party, vendor, items, notes, partyBillNumber, vendorBillNumber, billDate, taxRate, taxType, taxAmount, totalAmount, roundOffAmount } = req.body;
        const effectiveParty = party || vendor;
        const effectiveBillNumber = partyBillNumber || vendorBillNumber;

        if (effectiveParty) order.party = effectiveParty;
        if (items) order.items = items;
        if (notes !== undefined) order.notes = notes;
        if (effectiveBillNumber) order.partyBillNumber = effectiveBillNumber;
        order.billDate = billDate;
        order.taxRate = taxRate;
        order.taxType = taxType;
        order.taxAmount = taxAmount;
        order.totalAmount = totalAmount;
        if (roundOffAmount !== undefined) order.roundOffAmount = roundOffAmount;

        const shouldReceive = (isDirectInward || wasReceived) && (totalAmount > 0);
        order.status = shouldReceive ? 'received' : 'draft';

        await order.save();

        if (shouldReceive) {
            for (const item of items) {
                const itemId = item.item?._id || item.item;
                const itemDoc = await Item.findOne({ _id: itemId, ...tenantQuery(req) });
                if (itemDoc) {
                    const recQty = parseFloat(item.quantity) || 0;
                    const dmgQty = 0; 
                    const batchNum = `PO-${order.orderNumber}`;
                    const rate = parseFloat(item.price) || itemDoc.price;

                    if (recQty > 0) {
                        const previousQuantity = itemDoc.quantity || 0;
                        itemDoc.quantity = (itemDoc.quantity || 0) + recQty;

                        if (!itemDoc.batches) itemDoc.batches = [];
                        let batch = itemDoc.batches.find(b => b.price === rate && b.batchNumber === batchNum);
                        
                        if (batch) {
                            batch.quantity += recQty;
                        } else {
                            itemDoc.batches.push({
                                batchNumber: batchNum,
                                quantity: recQty,
                                price: rate,
                                receivedDate: Date.now()
                            });
                            batch = itemDoc.batches[itemDoc.batches.length - 1];
                        }
                        itemDoc.purchasePrice = rate;
                        await itemDoc.save();

                        await Transaction.create({
                            item: itemId,
                            type: 'inward',
                            quantity: recQty,
                            damagedQuantity: dmgQty,
                            reason: `PO ${order.orderNumber} Received`,
                            user: req.user._id,
                            previousQuantity,
                            newQuantity: itemDoc.quantity,
                            batchId: batch._id,
                            batchNumber: batch.batchNumber,
                            ...tenantQuery(req),
                        });
                    }
                }
            }

            await createPurchaseLedgerEntry({
                orderId: order._id,
                orderNumber: order.orderNumber,
                partyBillNumber: order.partyBillNumber,
                partyId: order.party,
                amount: order.totalAmount,
                tenantId: req.tenantId,
                userId: req.user._id,
                billDate: order.billDate,
                orderDate: order.orderDate,
            });
            await recalculatePartyBalance(order.party, req.tenantId);
        }

        sendResponse(res, 200, order, 'Purchase order updated successfully');
    } catch (error) {
        next(error);
    }
};

// @desc    Delete purchase order
// @route   DELETE /api/purchase-orders/:id
// @access  Private
export const deletePurchaseOrder = async (req, res, next) => {
    try {
        const order = await PurchaseOrder.findOne({ _id: req.params.id, ...tenantQuery(req) });
        if (!order) {
            return sendError(res, 404, 'Purchase order not found');
        }

        if (order.status === 'received' || order.status === 'billed') {
            await revertPurchaseOrder(order._id, order.party, req.tenantId, order.orderNumber);
        }

        await order.deleteOne();

        sendResponse(res, 200, {}, 'Purchase order deleted successfully');
    } catch (error) {
        next(error);
    }
};

// @desc    Update purchase order status
// @route   PATCH /api/purchase-orders/:id/status
// @access  Private
export const updatePOStatus = async (req, res, next) => {
    try {
        const { status } = req.body;
        const order = await PurchaseOrder.findOne({ _id: req.params.id, ...tenantQuery(req) });

        if (!order) {
            return sendError(res, 404, 'Purchase order not found');
        }

        // Check if transition is valid
        if (!isValidTransition('PurchaseOrder', order.status, status)) {
            return sendError(res, 400, `Invalid state transition from '${order.status}' to '${status}'`);
        }

        // Check approvals
        if (status !== 'draft' && order.approvalStatus === 'pending') {
            return sendError(res, 400, "Cannot change status. This Purchase Order is pending approval.");
        }

        // Logic for inventory update is now handled in receivePurchaseOrder
        // If status is updated manually without receiving items, we just update the text
        if (status === 'received' && order.status !== 'received') {
            return sendError(res, 400, "Please use the 'Receive Order' feature to mark this PO as received.");
        }

        order.status = status;
        await order.save();

        // If marked as billed, ensure ledger entry exists (if not already received)
        if (status === 'billed') {
            const alreadyInLedger = await Ledger.findOne({ partyType: 'Party', refId: order._id, refType: 'PurchaseOrder' });
            if (!alreadyInLedger) {
                createPurchaseLedgerEntry({
                    orderId: order._id,
                    orderNumber: order.orderNumber,
                    partyBillNumber: order.partyBillNumber,
                    partyId: order.party,
                    amount: order.totalAmount,
                    tenantId: req.tenantId,
                    userId: req.user._id,
                    billDate: order.billDate,
                    orderDate: order.orderDate,
                });
            }
        }

        sendResponse(res, 200, order, `Purchase order status updated to ${status}`);
    } catch (error) {
        next(error);
    }
};

// @desc    Approve or Reject a purchase order
// @route   PATCH /api/purchase-orders/:id/approve
// @access  Private (Admin/Manager only)
export const approvePurchaseOrder = async (req, res, next) => {
    try {
        const { approvalStatus, approvalNotes } = req.body;
        
        if (!['approved', 'rejected'].includes(approvalStatus)) {
            return sendError(res, 400, "Invalid approval status. Must be 'approved' or 'rejected'.");
        }

        const order = await PurchaseOrder.findOne({ _id: req.params.id, ...tenantQuery(req) });

        if (!order) {
            return sendError(res, 404, 'Purchase order not found');
        }

        if (order.approvalStatus !== 'pending') {
            return sendError(res, 400, `Cannot approve/reject. Current approval status is '${order.approvalStatus}'.`);
        }

        order.approvalStatus = approvalStatus;
        order.approvedBy = req.user._id;
        if (approvalNotes) {
            order.approvalNotes = approvalNotes;
        }
        
        // If approved, we can move the status to issued or received depending on settings
        if (approvalStatus === 'approved') {
            order.status = 'issued';
        } else if (approvalStatus === 'rejected') {
            order.status = 'void';
        }

        await order.save();

        // Notify the creator
        await sendNotification({
            tenantId: req.tenantId,
            userId: order.user, 
            title: `Purchase Order ${approvalStatus === 'approved' ? 'Approved' : 'Rejected'}`,
            message: `PO #${order.orderNumber} has been ${approvalStatus} by ${req.user.name}.`,
            type: approvalStatus === 'approved' ? 'success' : 'error',
        });

        sendResponse(res, 200, order, `Purchase order has been ${approvalStatus}.`);
    } catch (error) {
        next(error);
    }
};

// @desc    Receive purchase order and update stock
// @route   POST /api/purchase-orders/:id/receive
// @access  Private
export const receivePurchaseOrder = async (req, res, next) => {
    try {
        const { receivedItems, partyBillNumber, vendorBillNumber } = req.body; 
        const effectiveBillNumber = partyBillNumber || vendorBillNumber; 
        const order = await PurchaseOrder.findOne({ _id: req.params.id, ...tenantQuery(req) });

        if (!order) {
            return sendError(res, 404, 'Purchase order not found');
        }

        if (order.status === 'received') {
            return sendError(res, 400, 'Purchase order is already received');
        }

        if (!receivedItems || !Array.isArray(receivedItems)) {
            return sendError(res, 400, 'Invalid items data received');
        }

        for (const rItem of receivedItems) {
            const itemDoc = await Item.findOne({ _id: rItem.item, ...tenantQuery(req) });
            if (itemDoc) {
                const previousQuantity = itemDoc.quantity || 0;
                const recQty = parseFloat(rItem.receivedQuantity) || 0;
                const dmgQty = parseFloat(rItem.damagedQuantity) || 0;
                const batchNum = rItem.batchNumber || `PO-${order.orderNumber}`;
                const rate = parseFloat(rItem.price) || itemDoc.price;

                if (recQty > 0 || dmgQty > 0) {
                    // Update total quantities
                    itemDoc.quantity = (itemDoc.quantity || 0) + recQty;
                    if (dmgQty > 0) {
                        itemDoc.damagedQuantity = (itemDoc.damagedQuantity || 0) + dmgQty;
                    }

                    let sqftRate = 0;
                    if (itemDoc.sqFtPerPc > 0) {
                        // rate is typically per box if pcsPerBox > 0
                        const sqFtPerBox = (itemDoc.pcsPerBox || 1) * itemDoc.sqFtPerPc;
                        if (sqFtPerBox > 0) {
                            sqftRate = Number((rate / sqFtPerBox).toFixed(4));
                        }
                    }

                    // Handle Batches
                    if (!itemDoc.batches) itemDoc.batches = [];
                    let batch = itemDoc.batches.find(b => b.price === rate && b.batchNumber === batchNum);
                    
                    if (batch) {
                        batch.quantity += recQty;
                    } else {
                        itemDoc.batches.push({
                            batchNumber: batchNum,
                            quantity: recQty,
                            price: rate,
                            purchasePriceSqFt: sqftRate,
                            receivedDate: Date.now()
                        });
                        batch = itemDoc.batches[itemDoc.batches.length - 1];
                    }

                    itemDoc.purchasePrice = rate;
                    if (sqftRate > 0) {
                        itemDoc.purchasePriceSqFt = sqftRate;
                    }
                    await itemDoc.save();

                    // Create transaction record
                    await Transaction.create({
                        item: rItem.item,
                        type: 'inward',
                        quantity: recQty,
                        damagedQuantity: dmgQty,
                        reason: `PO ${order.orderNumber} Received`,
                        user: req.user._id,
                        previousQuantity,
                        newQuantity: itemDoc.quantity,
                        batchId: batch._id,
                        batchNumber: batch.batchNumber,
                        ...tenantQuery(req),
                    });
                }
            }
        }

        if (effectiveBillNumber) {
            order.partyBillNumber = effectiveBillNumber;
        }

        order.status = 'received';
        await order.save();

        // ── Auto-create party ledger credit entry ──
        createPurchaseLedgerEntry({
            orderId: order._id,
            orderNumber: order.orderNumber,
            partyBillNumber: order.partyBillNumber,
            partyId: order.party,
            amount: order.totalAmount,
            tenantId: req.tenantId,
            userId: req.user._id,
            billDate: order.billDate,
            orderDate: order.orderDate,
        });

        sendResponse(res, 200, order, 'Purchase order received successfully');
    } catch (error) {
        next(error);
    }
};
