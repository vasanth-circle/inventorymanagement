import QRCode from 'qrcode';
import xlsx from 'xlsx';
import Asset from '../models/Asset.js';
import Location from '../models/Location.js';
import { AppUser } from '../models/User.js';

// Helper: generate next asset tag for a tenant
const generateAssetTag = async (tenantId) => {
    const count = await Asset.countDocuments({ tenantId });
    const padded = String(count + 1).padStart(4, '0');
    return `AST-${padded}`;
};

// Helper: calculate depreciation metrics
export const calculateDepreciationValue = (asset, targetDate = new Date()) => {
    const cost = Number(asset.purchaseCost) || 0;
    const rate = Number(asset.depreciationRate) || 0;
    const salvage = Number(asset.salvageValue) || 0;
    const method = asset.depreciationMethod || 'Straight-Line';

    if (!cost || !asset.purchaseDate || !rate) {
        return {
            bookValue: cost,
            accumulatedDepreciation: 0,
            annualDepreciation: 0,
            yearsElapsed: 0
        };
    }

    const pDate = new Date(asset.purchaseDate);
    const tDate = new Date(targetDate);
    const diffTime = Math.max(0, tDate - pDate);
    const yearsElapsed = diffTime / (365.25 * 24 * 60 * 60 * 1000);

    let annualDepreciation = 0;
    let accumulatedDepreciation = 0;
    let bookValue = cost;

    if (method === 'Written-Down-Value') {
        const r = rate / 100;
        bookValue = cost * Math.pow(Math.max(0, 1 - r), yearsElapsed);
        bookValue = Math.max(salvage, Math.round(bookValue));
        accumulatedDepreciation = Math.max(0, cost - bookValue);
        annualDepreciation = Math.round(bookValue * r);
    } else {
        const depreciableAmount = Math.max(0, cost - salvage);
        annualDepreciation = Math.round(depreciableAmount * (rate / 100));
        accumulatedDepreciation = Math.min(depreciableAmount, Math.round(annualDepreciation * yearsElapsed));
        bookValue = Math.max(salvage, cost - accumulatedDepreciation);
    }

    return {
        bookValue,
        accumulatedDepreciation,
        annualDepreciation,
        yearsElapsed: Number(yearsElapsed.toFixed(2))
    };
};

// @desc    Get all assets
// @route   GET /api/assets
// @access  Private
export const getAssets = async (req, res) => {
    try {
        const { status, assetType, category, branch, search } = req.query;
        const filter = { tenantId: req.user.tenantId };

        if (status) filter.status = status;
        if (assetType) filter.assetType = assetType;
        if (category) filter.category = category;
        if (branch) filter.branch = branch;
        if (search) {
            filter.$or = [
                { name: { $regex: search, $options: 'i' } },
                { assetTag: { $regex: search, $options: 'i' } },
                { serialNumber: { $regex: search, $options: 'i' } }
            ];
        }

        const assets = await Asset.find(filter)
            .populate({ path: 'branch', model: Location, select: 'name mapLink' })
            .populate({ path: 'assignee', model: AppUser, select: 'name email role' })
            .populate({ path: 'createdBy', model: AppUser, select: 'name' })
            .sort({ createdAt: -1 });

        res.json({
            success: true,
            count: assets.length,
            data: assets
        });
    } catch (error) {
        console.error('Error in getAssets:', error);
        res.status(500).json({ success: false, message: 'Server Error', error: error.message });
    }
};

// @desc    Get asset statistics for dashboard
// @route   GET /api/assets/dashboard
// @access  Private
export const getAssetStats = async (req, res) => {
    try {
        const assets = await Asset.find({ tenantId: req.user.tenantId });

        const totalAssets = assets.length;
        const totalSystems = assets.filter(a => a.assetType === 'System').length;
        const totalVehicles = assets.filter(a => a.assetType === 'Vehicle').length;
        const activeAssets = assets.filter(a => a.status === 'Available' || a.status === 'Assigned').length;
        const inServiceAssets = assets.filter(a => a.status === 'In Service').length;
        const retiredAssets = assets.filter(a => a.status === 'Retired').length;

        // Financial totals
        const totalPurchaseValue = assets.reduce((sum, a) => sum + (a.purchaseCost || 0), 0);
        const totalCurrentValue = assets.reduce((sum, a) => sum + (a.currentValue || a.purchaseCost || 0), 0);

        // Warranty alerts (expiring within 30 days)
        const thirtyDaysFromNow = new Date();
        thirtyDaysFromNow.setDate(thirtyDaysFromNow.getDate() + 30);
        const warrantyExpiringSoon = assets.filter(a =>
            a.warrantyExpiry && new Date(a.warrantyExpiry) <= thirtyDaysFromNow && new Date(a.warrantyExpiry) >= new Date()
        ).length;

        // Insurance expiring (vehicles)
        const insuranceExpiringSoon = assets.filter(a =>
            a.insuranceData?.expiryDate &&
            new Date(a.insuranceData.expiryDate) <= thirtyDaysFromNow &&
            new Date(a.insuranceData.expiryDate) >= new Date()
        ).length;

        // Status breakdown
        const statusBreakdown = {
            Available: assets.filter(a => a.status === 'Available').length,
            Assigned: assets.filter(a => a.status === 'Assigned').length,
            'In Service': assets.filter(a => a.status === 'In Service').length,
            Returned: assets.filter(a => a.status === 'Returned').length,
            Retired: retiredAssets,
        };

        // Category breakdown
        const categoryBreakdown = {};
        assets.forEach(a => {
            const cat = a.category || 'Other';
            categoryBreakdown[cat] = (categoryBreakdown[cat] || 0) + 1;
        });

        // Type breakdown
        const typeBreakdown = {};
        assets.forEach(a => {
            typeBreakdown[a.assetType] = (typeBreakdown[a.assetType] || 0) + 1;
        });

        // Total maintenance cost
        const totalMaintenanceCost = assets.reduce((sum, a) => {
            return sum + (a.maintenanceLogs || []).reduce((s, log) => s + (log.cost || 0), 0);
        }, 0);

        // Get recent assets (populated)
        const recentAssets = await Asset.find({ tenantId: req.user.tenantId })
            .populate({ path: 'branch', model: Location, select: 'name' })
            .populate({ path: 'assignee', model: AppUser, select: 'name' })
            .sort({ createdAt: -1 })
            .limit(8);

        // Warranty alerts details
        const warrantyAlerts = await Asset.find({
            tenantId: req.user.tenantId,
            warrantyExpiry: { $gte: new Date(), $lte: thirtyDaysFromNow }
        }).select('name assetTag warrantyExpiry category');

        const insuranceAlerts = await Asset.find({
            tenantId: req.user.tenantId,
            'insuranceData.expiryDate': { $gte: new Date(), $lte: thirtyDaysFromNow }
        }).select('name assetTag insuranceData.expiryDate');

        res.json({
            success: true,
            data: {
                totalAssets,
                totalSystems,
                totalVehicles,
                activeAssets,
                inServiceAssets,
                retiredAssets,
                warrantyExpiringSoon,
                insuranceExpiringSoon,
                totalPurchaseValue,
                totalCurrentValue,
                totalMaintenanceCost,
                statusBreakdown,
                categoryBreakdown,
                typeBreakdown,
                recentAssets,
                warrantyAlerts,
                insuranceAlerts,
            }
        });
    } catch (error) {
        console.error('Error in getAssetStats:', error);
        res.status(500).json({ success: false, message: 'Server Error', error: error.message });
    }
};

// @desc    Get single asset
// @route   GET /api/assets/:id
// @access  Private
export const getAssetById = async (req, res) => {
    try {
        const asset = await Asset.findOne({
            _id: req.params.id,
            tenantId: req.user.tenantId
        })
        .populate({ path: 'branch', model: Location, select: 'name mapLink' })
        .populate({ path: 'assignee', model: AppUser, select: 'name email role' })
        .populate({ path: 'createdBy', model: AppUser, select: 'name' })
        .populate({ path: 'custodyLogs.previousAssignee', model: AppUser, select: 'name email role' })
        .populate({ path: 'custodyLogs.newAssignee', model: AppUser, select: 'name email role' })
        .populate({ path: 'custodyLogs.performedBy', model: AppUser, select: 'name' })
        .populate({ path: 'custodyLogs.previousBranch', model: Location, select: 'name' })
        .populate({ path: 'custodyLogs.newBranch', model: Location, select: 'name' });

        if (!asset) {
            return res.status(404).json({ success: false, message: 'Asset not found' });
        }

        res.json({ success: true, data: asset });
    } catch (error) {
        console.error('Error in getAssetById:', error);
        res.status(500).json({ success: false, message: 'Server Error', error: error.message });
    }
};

// @desc    Create new asset
// @route   POST /api/assets
// @access  Private
export const createAsset = async (req, res) => {
    try {
        const {
            name, assetType, category, make, model, condition,
            serialNumber, insuranceData,
            purchaseDate, purchaseCost, currentValue, depreciationRate, salvageValue, depreciationMethod,
            vendor, warrantyExpiry,
            branch, assignee, status, notes
        } = req.body;

        const assetTag = await generateAssetTag(req.user.tenantId);

        const initialCustodyLogs = [];
        if (assignee) {
            initialCustodyLogs.push({
                date: new Date(),
                action: 'Check-Out',
                newAssignee: assignee,
                newBranch: branch,
                condition: condition || 'Good',
                notes: 'Initial Assignment upon asset creation',
                performedBy: req.user._id
            });
        }

        const asset = new Asset({
            tenantId: req.user.tenantId,
            assetTag,
            name,
            assetType,
            category: category || 'Other',
            make,
            model,
            condition: condition || 'Good',
            serialNumber: (assetType === 'System' || assetType === 'Networking') ? serialNumber : undefined,
            insuranceData: assetType === 'Vehicle' ? insuranceData : undefined,
            purchaseDate: purchaseDate || undefined,
            purchaseCost: purchaseCost || 0,
            currentValue: currentValue || purchaseCost || 0,
            depreciationRate: depreciationRate || 0,
            salvageValue: salvageValue || 0,
            depreciationMethod: depreciationMethod || 'Straight-Line',
            vendor,
            warrantyExpiry: warrantyExpiry || undefined,
            branch,
            assignee: assignee || null,
            status: assignee ? 'Assigned' : (status || 'Available'),
            custodyLogs: initialCustodyLogs,
            notes,
            createdBy: req.user._id
        });

        const savedAsset = await asset.save();

        const populatedAsset = await Asset.findById(savedAsset._id)
            .populate({ path: 'branch', model: Location, select: 'name mapLink' })
            .populate({ path: 'assignee', model: AppUser, select: 'name email role' })
            .populate({ path: 'createdBy', model: AppUser, select: 'name' });

        res.status(201).json({
            success: true,
            data: populatedAsset,
            message: 'Asset created successfully'
        });
    } catch (error) {
        console.error('Error in createAsset:', error);
        if (error.name === 'ValidationError') {
            const messages = Object.values(error.errors).map(err => err.message);
            return res.status(400).json({ success: false, message: messages.join(', ') });
        }
        res.status(500).json({ success: false, message: 'Server Error', error: error.message });
    }
};

// @desc    Update asset
// @route   PUT /api/assets/:id
// @access  Private
export const updateAsset = async (req, res) => {
    try {
        const {
            name, assetType, category, make, model, condition,
            serialNumber, insuranceData,
            purchaseDate, purchaseCost, currentValue, depreciationRate, salvageValue, depreciationMethod,
            vendor, warrantyExpiry,
            branch, assignee, status, notes
        } = req.body;

        let asset = await Asset.findOne({
            _id: req.params.id,
            tenantId: req.user.tenantId
        });

        if (!asset) {
            return res.status(404).json({ success: false, message: 'Asset not found' });
        }

        // Automatic custody tracking on assignment changes
        const prevAssigneeStr = asset.assignee ? asset.assignee.toString() : '';
        const newAssigneeStr = assignee ? assignee.toString() : '';
        const prevBranchStr = asset.branch ? asset.branch.toString() : '';
        const newBranchStr = branch ? branch.toString() : '';

        if (prevAssigneeStr !== newAssigneeStr) {
            if (!newAssigneeStr && prevAssigneeStr) {
                // Check-in
                asset.custodyLogs.unshift({
                    date: new Date(),
                    action: 'Check-In',
                    previousAssignee: asset.assignee,
                    newAssignee: null,
                    previousBranch: asset.branch,
                    newBranch: branch || asset.branch,
                    condition: condition || asset.condition,
                    notes: 'Returned / Check-In via asset edit',
                    performedBy: req.user._id
                });
            } else if (newAssigneeStr && !prevAssigneeStr) {
                // Check-out
                asset.custodyLogs.unshift({
                    date: new Date(),
                    action: 'Check-Out',
                    previousAssignee: null,
                    newAssignee: assignee,
                    previousBranch: asset.branch,
                    newBranch: branch || asset.branch,
                    condition: condition || asset.condition,
                    notes: 'Assigned / Check-Out via asset edit',
                    performedBy: req.user._id
                });
            } else {
                // Transfer between employees
                asset.custodyLogs.unshift({
                    date: new Date(),
                    action: 'Transfer',
                    previousAssignee: asset.assignee,
                    newAssignee: assignee,
                    previousBranch: asset.branch,
                    newBranch: branch || asset.branch,
                    condition: condition || asset.condition,
                    notes: 'Transfer between users via asset edit',
                    performedBy: req.user._id
                });
            }
        } else if (prevBranchStr && newBranchStr && prevBranchStr !== newBranchStr) {
            // Relocation
            asset.custodyLogs.unshift({
                date: new Date(),
                action: 'Relocation',
                previousAssignee: asset.assignee,
                newAssignee: asset.assignee,
                previousBranch: asset.branch,
                newBranch: branch,
                condition: condition || asset.condition,
                notes: 'Branch relocation',
                performedBy: req.user._id
            });
        }

        asset.name = name || asset.name;
        asset.assetType = assetType || asset.assetType;
        asset.category = category || asset.category;
        asset.make = make !== undefined ? make : asset.make;
        asset.model = model !== undefined ? model : asset.model;
        asset.condition = condition || asset.condition;

        if (asset.assetType === 'System' || asset.assetType === 'Networking') {
            asset.serialNumber = serialNumber;
            asset.insuranceData = undefined;
        } else if (asset.assetType === 'Vehicle') {
            asset.insuranceData = insuranceData;
            asset.serialNumber = undefined;
        } else {
            asset.serialNumber = undefined;
            asset.insuranceData = undefined;
        }

        if (purchaseDate !== undefined) asset.purchaseDate = purchaseDate || undefined;
        if (purchaseCost !== undefined) asset.purchaseCost = purchaseCost;
        if (currentValue !== undefined) asset.currentValue = currentValue;
        if (depreciationRate !== undefined) asset.depreciationRate = depreciationRate;
        if (salvageValue !== undefined) asset.salvageValue = salvageValue;
        if (depreciationMethod !== undefined) asset.depreciationMethod = depreciationMethod;
        if (vendor !== undefined) asset.vendor = vendor;
        if (warrantyExpiry !== undefined) asset.warrantyExpiry = warrantyExpiry || undefined;
        if (branch) asset.branch = branch;
        if (assignee !== undefined) asset.assignee = assignee || null;
        if (status) asset.status = status;
        if (notes !== undefined) asset.notes = notes;

        await asset.save();

        const updatedAsset = await Asset.findById(asset._id)
            .populate({ path: 'branch', model: Location, select: 'name mapLink' })
            .populate({ path: 'assignee', model: AppUser, select: 'name email role' })
            .populate({ path: 'createdBy', model: AppUser, select: 'name' })
            .populate({ path: 'custodyLogs.previousAssignee', model: AppUser, select: 'name email role' })
            .populate({ path: 'custodyLogs.newAssignee', model: AppUser, select: 'name email role' })
            .populate({ path: 'custodyLogs.performedBy', model: AppUser, select: 'name' })
            .populate({ path: 'custodyLogs.previousBranch', model: Location, select: 'name' })
            .populate({ path: 'custodyLogs.newBranch', model: Location, select: 'name' });

        res.json({
            success: true,
            data: updatedAsset,
            message: 'Asset updated successfully'
        });
    } catch (error) {
        console.error('Error in updateAsset:', error);
        if (error.name === 'ValidationError') {
            const messages = Object.values(error.errors).map(err => err.message);
            return res.status(400).json({ success: false, message: messages.join(', ') });
        }
        res.status(500).json({ success: false, message: 'Server Error', error: error.message });
    }
};

// @desc    Delete asset
// @route   DELETE /api/assets/:id
// @access  Private
export const deleteAsset = async (req, res) => {
    try {
        const asset = await Asset.findOne({
            _id: req.params.id,
            tenantId: req.user.tenantId
        });

        if (!asset) {
            return res.status(404).json({ success: false, message: 'Asset not found' });
        }

        await asset.deleteOne();

        res.json({
            success: true,
            message: 'Asset deleted successfully'
        });
    } catch (error) {
        console.error('Error in deleteAsset:', error);
        res.status(500).json({ success: false, message: 'Server Error', error: error.message });
    }
};

// @desc    Record custody change (Check-Out, Check-In, Transfer)
// @route   POST /api/assets/:id/custody
// @access  Private
export const recordCustodyHandover = async (req, res) => {
    try {
        const { action, assignee, branch, condition, notes } = req.body;
        const asset = await Asset.findOne({ _id: req.params.id, tenantId: req.user.tenantId });
        if (!asset) return res.status(404).json({ success: false, message: 'Asset not found' });

        const prevAssignee = asset.assignee;
        const prevBranch = asset.branch;

        const log = {
            date: new Date(),
            action: action || (assignee ? 'Check-Out' : 'Check-In'),
            previousAssignee: prevAssignee,
            newAssignee: assignee || null,
            previousBranch: prevBranch,
            newBranch: branch || prevBranch,
            condition: condition || asset.condition,
            notes: notes || '',
            performedBy: req.user._id
        };

        asset.custodyLogs.unshift(log);

        if (assignee !== undefined) {
            asset.assignee = assignee || null;
            asset.status = assignee ? 'Assigned' : 'Available';
        }
        if (branch) asset.branch = branch;
        if (condition) asset.condition = condition;

        await asset.save();

        const updated = await Asset.findById(asset._id)
            .populate({ path: 'branch', model: Location, select: 'name mapLink' })
            .populate({ path: 'assignee', model: AppUser, select: 'name email role' })
            .populate({ path: 'custodyLogs.previousAssignee', model: AppUser, select: 'name email role' })
            .populate({ path: 'custodyLogs.newAssignee', model: AppUser, select: 'name email role' })
            .populate({ path: 'custodyLogs.performedBy', model: AppUser, select: 'name' })
            .populate({ path: 'custodyLogs.previousBranch', model: Location, select: 'name' })
            .populate({ path: 'custodyLogs.newBranch', model: Location, select: 'name' });

        res.json({
            success: true,
            message: `Custody recorded: ${log.action}`,
            data: updated
        });
    } catch (err) {
        console.error('Error in recordCustodyHandover:', err);
        res.status(500).json({ success: false, message: 'Server Error', error: err.message });
    }
};

// @desc    Retire / Dispose Asset
// @route   POST /api/assets/:id/dispose
// @access  Private
export const disposeAsset = async (req, res) => {
    try {
        const { disposalType, salvageAmount, soldTo, reason, disposalDate } = req.body;
        const asset = await Asset.findOne({ _id: req.params.id, tenantId: req.user.tenantId });
        if (!asset) return res.status(404).json({ success: false, message: 'Asset not found' });

        asset.status = 'Retired';
        asset.disposalData = {
            disposalDate: disposalDate || new Date(),
            disposalType: disposalType || 'Write-Off',
            salvageAmount: Number(salvageAmount) || 0,
            soldTo: soldTo || '',
            reason: reason || ''
        };

        asset.custodyLogs.unshift({
            date: new Date(),
            action: 'Relocation',
            previousAssignee: asset.assignee,
            newAssignee: null,
            previousBranch: asset.branch,
            newBranch: asset.branch,
            condition: asset.condition,
            notes: `Disposed/Retired: ${disposalType}. ${reason ? 'Reason: ' + reason : ''}`,
            performedBy: req.user._id
        });
        asset.assignee = null;

        await asset.save();
        res.json({ success: true, message: 'Asset retired successfully', data: asset });
    } catch (err) {
        console.error('Error in disposeAsset:', err);
        res.status(500).json({ success: false, message: 'Server Error', error: err.message });
    }
};

// @desc    Generate QR Code for Asset Tag Label
// @route   GET /api/assets/:id/qrcode
// @access  Private
export const generateAssetQRCode = async (req, res) => {
    try {
        const asset = await Asset.findOne({ _id: req.params.id, tenantId: req.user.tenantId })
            .populate({ path: 'branch', model: Location, select: 'name' })
            .populate({ path: 'assignee', model: AppUser, select: 'name' });

        if (!asset) return res.status(404).json({ success: false, message: 'Asset not found' });

        const qrContent = JSON.stringify({
            tag: asset.assetTag,
            name: asset.name,
            sn: asset.serialNumber || 'N/A',
            loc: asset.branch?.name || 'N/A',
            cat: asset.category || asset.assetType
        });

        const qrDataUrl = await QRCode.toDataURL(qrContent, {
            errorCorrectionLevel: 'M',
            margin: 1,
            width: 256,
            color: { dark: '#0f172a', light: '#ffffff' }
        });

        res.json({
            success: true,
            qrCode: qrDataUrl,
            assetTag: asset.assetTag,
            name: asset.name,
            asset: {
                _id: asset._id,
                assetTag: asset.assetTag,
                name: asset.name,
                make: asset.make,
                model: asset.model,
                serialNumber: asset.serialNumber,
                branch: asset.branch?.name,
                assignee: asset.assignee?.name,
                condition: asset.condition,
                status: asset.status
            }
        });
    } catch (err) {
        console.error('Error generating asset QR code:', err);
        res.status(500).json({ success: false, message: 'Error generating QR code', error: err.message });
    }
};

// @desc    Calculate or apply depreciation
// @route   POST /api/assets/:id/depreciate
// @access  Private
export const calculateAssetDepreciation = async (req, res) => {
    try {
        const { apply } = req.body;
        const asset = await Asset.findOne({ _id: req.params.id, tenantId: req.user.tenantId });
        if (!asset) return res.status(404).json({ success: false, message: 'Asset not found' });

        const dep = calculateDepreciationValue(asset);

        if (apply) {
            asset.currentValue = dep.bookValue;
            await asset.save();
        }

        res.json({
            success: true,
            data: {
                ...dep,
                applied: Boolean(apply),
                currentValue: dep.bookValue
            }
        });
    } catch (err) {
        console.error('Error in calculateAssetDepreciation:', err);
        res.status(500).json({ success: false, message: 'Server Error', error: err.message });
    }
};

// @desc    Download sample Excel template for assets
// @route   GET /api/assets/template
// @access  Private
export const downloadAssetTemplate = async (req, res) => {
    try {
        const workbook = xlsx.utils.book_new();
        const headers = [
            'Asset Name', 'Type', 'Category', 'Make', 'Model', 'Condition',
            'Serial Number', 'Purchase Date (YYYY-MM-DD)', 'Purchase Cost',
            'Depreciation Rate %', 'Vendor', 'Warranty Expiry (YYYY-MM-DD)',
            'Branch Name', 'Status', 'Notes'
        ];
        const sampleData = [
            {
                'Asset Name': 'MacBook Pro 16" M3',
                'Type': 'System',
                'Category': 'Laptop',
                'Make': 'Apple',
                'Model': 'A2991',
                'Condition': 'Excellent',
                'Serial Number': 'C02G319XMD6R',
                'Purchase Date (YYYY-MM-DD)': '2025-01-15',
                'Purchase Cost': 189000,
                'Depreciation Rate %': 20,
                'Vendor': 'iStore Commercial',
                'Warranty Expiry (YYYY-MM-DD)': '2028-01-14',
                'Branch Name': 'Main Warehouse',
                'Status': 'Available',
                'Notes': 'High performance engineering workstation'
            },
            {
                'Asset Name': 'Executive Ergonomic Chair',
                'Type': 'Furniture',
                'Category': 'Chair',
                'Make': 'Featherlite',
                'Model': 'Optima Mesh',
                'Condition': 'Good',
                'Serial Number': '',
                'Purchase Date (YYYY-MM-DD)': '2024-06-20',
                'Purchase Cost': 14500,
                'Depreciation Rate %': 10,
                'Vendor': 'Featherlite Office Systems',
                'Warranty Expiry (YYYY-MM-DD)': '2027-06-19',
                'Branch Name': 'Head Office',
                'Status': 'Available',
                'Notes': 'Office ergonomic seating'
            }
        ];

        const worksheet = xlsx.utils.json_to_sheet(sampleData, { header: headers });
        worksheet['!cols'] = headers.map(() => ({ wch: 22 }));
        xlsx.utils.book_append_sheet(workbook, worksheet, 'Asset Template');

        const buffer = xlsx.write(workbook, { type: 'buffer', bookType: 'xlsx' });
        res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
        res.setHeader('Content-Disposition', 'attachment; filename=asset_import_template.xlsx');
        res.send(buffer);
    } catch (err) {
        console.error('Error generating asset template:', err);
        res.status(500).json({ success: false, message: 'Server error generating template' });
    }
};

// @desc    Bulk import assets from Excel / CSV
// @route   POST /api/assets/bulk-import
// @access  Private
export const bulkImportAssets = async (req, res) => {
    try {
        if (!req.file) {
            return res.status(400).json({ success: false, message: 'Please upload an Excel or CSV file' });
        }

        const workbook = xlsx.read(req.file.buffer, { type: 'buffer' });
        const sheetName = workbook.SheetNames[0];
        const rows = xlsx.utils.sheet_to_json(workbook.Sheets[sheetName], { defval: '' });

        if (!rows || rows.length === 0) {
            return res.status(400).json({ success: false, message: 'The uploaded sheet is empty' });
        }

        const locations = await Location.find({ tenantId: req.user.tenantId });
        const defaultBranch = locations[0]?._id;

        const imported = [];
        const errors = [];

        for (let i = 0; i < rows.length; i++) {
            const row = rows[i];
            const rowNum = i + 2;

            const name = (row['Asset Name'] || row['Name'] || row['assetName'] || '').trim();
            if (!name) {
                errors.push(`Row ${rowNum}: Asset Name is required`);
                continue;
            }

            const assetType = (row['Type'] || row['Asset Type'] || 'Other').trim();
            const category = (row['Category'] || 'Other').trim();
            const make = (row['Make'] || row['Brand'] || '').trim();
            const model = (row['Model'] || '').trim();
            const condition = (row['Condition'] || 'Good').trim();
            const serialNumber = (row['Serial Number'] || row['Serial'] || '').toString().trim();
            const purchaseCost = Number(row['Purchase Cost'] || row['Cost'] || 0) || 0;
            const depRate = Number(row['Depreciation Rate %'] || row['Depreciation Rate'] || 0) || 0;
            const vendor = (row['Vendor'] || row['Supplier'] || '').trim();
            const status = (row['Status'] || 'Available').trim();
            const notes = (row['Notes'] || '').trim();

            const branchName = (row['Branch Name'] || row['Branch'] || row['Location'] || '').trim();
            let branch = defaultBranch;
            if (branchName) {
                const found = locations.find(l => l.name.toLowerCase() === branchName.toLowerCase());
                if (found) branch = found._id;
            }

            if (!branch) {
                errors.push(`Row ${rowNum}: No branch found or configured for tenant`);
                continue;
            }

            let purchaseDate;
            const rawPDate = row['Purchase Date (YYYY-MM-DD)'] || row['Purchase Date'];
            if (rawPDate) {
                const d = new Date(rawPDate);
                if (!isNaN(d.getTime())) purchaseDate = d;
            }

            let warrantyExpiry;
            const rawWDate = row['Warranty Expiry (YYYY-MM-DD)'] || row['Warranty Expiry'];
            if (rawWDate) {
                const d = new Date(rawWDate);
                if (!isNaN(d.getTime())) warrantyExpiry = d;
            }

            const assetTag = await generateAssetTag(req.user.tenantId);

            const asset = new Asset({
                tenantId: req.user.tenantId,
                assetTag,
                name,
                assetType: ['System', 'Vehicle', 'Furniture', 'Networking', 'Other'].includes(assetType) ? assetType : 'Other',
                category,
                make,
                model,
                condition: ['Excellent', 'Good', 'Fair', 'Poor'].includes(condition) ? condition : 'Good',
                serialNumber,
                purchaseDate,
                purchaseCost,
                currentValue: purchaseCost,
                depreciationRate: depRate,
                vendor,
                warrantyExpiry,
                branch,
                status: ['Available', 'Assigned', 'In Service', 'Returned', 'Retired'].includes(status) ? status : 'Available',
                notes,
                createdBy: req.user._id,
                custodyLogs: [{
                    date: new Date(),
                    action: 'Check-In',
                    condition: condition || 'Good',
                    notes: 'Initial Bulk Import Onboarding',
                    performedBy: req.user._id
                }]
            });

            await asset.save();
            imported.push(asset);
        }

        res.json({
            success: true,
            importedCount: imported.length,
            errorCount: errors.length,
            errors,
            message: `Successfully imported ${imported.length} asset(s)${errors.length ? ` with ${errors.length} warning(s)` : ''}`
        });
    } catch (err) {
        console.error('Error in bulkImportAssets:', err);
        res.status(500).json({ success: false, message: 'Server error during bulk import', error: err.message });
    }
};

// @desc    Add maintenance log to asset
// @route   POST /api/assets/:id/maintenance
// @access  Private
export const addMaintenanceLog = async (req, res) => {
    try {
        const { date, description, cost, performedBy, type } = req.body;

        if (!description) {
            return res.status(400).json({ success: false, message: 'Description is required' });
        }

        const asset = await Asset.findOne({
            _id: req.params.id,
            tenantId: req.user.tenantId
        });

        if (!asset) {
            return res.status(404).json({ success: false, message: 'Asset not found' });
        }

        asset.maintenanceLogs.unshift({
            date: date || new Date(),
            description,
            cost: cost || 0,
            performedBy,
            type: type || 'Other'
        });

        await asset.save();

        res.status(201).json({
            success: true,
            data: asset.maintenanceLogs[0],
            message: 'Maintenance log added'
        });
    } catch (error) {
        console.error('Error in addMaintenanceLog:', error);
        res.status(500).json({ success: false, message: 'Server Error', error: error.message });
    }
};

// @desc    Get all maintenance logs across all assets
// @route   GET /api/assets/maintenance/all
// @access  Private
export const getAllMaintenanceLogs = async (req, res) => {
    try {
        const assets = await Asset.find({ tenantId: req.user.tenantId })
            .select('name assetTag category maintenanceLogs')
            .populate({ path: 'assignee', model: AppUser, select: 'name' });

        const logs = [];
        assets.forEach(asset => {
            (asset.maintenanceLogs || []).forEach(log => {
                logs.push({
                    ...log.toObject(),
                    assetId: asset._id,
                    assetName: asset.name,
                    assetTag: asset.assetTag,
                    assetCategory: asset.category,
                });
            });
        });

        logs.sort((a, b) => new Date(b.date) - new Date(a.date));

        res.json({ success: true, count: logs.length, data: logs });
    } catch (error) {
        console.error('Error in getAllMaintenanceLogs:', error);
        res.status(500).json({ success: false, message: 'Server Error', error: error.message });
    }
};
