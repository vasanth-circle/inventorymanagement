import { useState, useContext, useEffect } from 'react';
import { Link } from 'react-router-dom';
import { InventoryContext } from '../context/InventoryContext';
import { formatCurrency, formatDateTime, exportToCSV } from '../utils/helpers';
import toast from 'react-hot-toast';
import api from '../utils/api';
import { printTallyLedger, printTallyReceivables } from '../utils/printTemplates';
import { printDocument, generatePurchaseOrderHtml, executePrint } from '../utils/printTemplates';
import Drawer from '../components/ui/Drawer';
import SearchableSelect from '../components/SearchableSelect';

const Reports = () => {
    const { fetchTransactions, fetchSalesOrders, fetchItems, billingSettings } = useContext(InventoryContext);
    const [reportType, setReportType] = useState('stock');
    const [filters, setFilters] = useState({
        startDate: '',
        endDate: '',
    });
    const [reportData, setReportData] = useState([]);
    const [loading, setLoading] = useState(false);
    const [parties, setParties] = useState([]);
    const [selectedParty, setSelectedParty] = useState('');
    const [summary, setSummary] = useState(null); // For detailed ledger summary
    const [selectedUser, setSelectedUser] = useState(null); // For Sales by User details
    const [itemsList, setItemsList] = useState([]);
    const [selectedItem, setSelectedItem] = useState('');

    useEffect(() => {
        api.get('/parties?limit=1000').then(res => setParties(res.data.data?.partys || res.data.data?.parties || res.data.partys || res.data.parties || [])).catch(() => {});
        api.get('/items?limit=5000').then(res => setItemsList(res.data.items || res.data.data?.items || [])).catch(() => {});
    }, []);

    const handleGenerateReport = async () => {
        setLoading(true);
        try {
            if (reportType === 'stock') {
                const data = await fetchItems({ limit: 5000 });
                if (data && data.items) {
                    setReportData(data.items);
                    toast.success('Current Stock report generated');
                }
            } else if (reportType === 'inward') {
                const data = await fetchTransactions({ ...filters, type: 'inward', limit: 5000 });
                if (data && data.transactions) {
                    setReportData(data.transactions);
                    toast.success('Inward Flow report generated');
                }
            } else if (reportType === 'sales') {
                const data = await fetchSalesOrders({ ...filters, type: 'invoice', limit: 5000 });
                if (data && data.orders) {
                    setReportData(data.orders);
                    toast.success('Sales report generated');
                }
            } else if (reportType === 'performance') {
                const data = await fetchSalesOrders({ ...filters, limit: 5000 });
                if (data && data.orders) {
                    // Aggregate by user
                    const userMap = {};
                    data.orders.forEach(order => {
                        const userName = order.user?.name || 'Unknown';
                        if (!userMap[userName]) {
                            userMap[userName] = { 
                                name: userName, 
                                invoiceAmount: 0, 
                                invoiceCount: 0,
                                quotationAmount: 0,
                                quotationCount: 0,
                                orders: [] 
                            };
                        }

                        // True sale value = totalAmount − oldBalance + advanceAmount
                        const trueSaleValue = (order.totalAmount || 0) - (order.oldBalance || 0) + (order.advanceAmount || 0);
                        if (order.isEstimation || order.orderNumber?.startsWith('E-')) {
                            userMap[userName].quotationAmount += trueSaleValue;
                            userMap[userName].quotationCount += 1;
                        } else if (order.status !== 'void' && order.status !== 'cancelled') {
                            userMap[userName].invoiceAmount += trueSaleValue;
                            userMap[userName].invoiceCount += 1;
                        }

                        userMap[userName].orders.push(order);
                    });
                    setReportData(Object.values(userMap).sort((a, b) => b.invoiceAmount - a.invoiceAmount));
                    toast.success('Sales Performance report generated');
                }
            } else if (reportType === 'daywise_receivables') {
                const params = {};
                if (filters.startDate) params.from = filters.startDate;
                if (filters.endDate) params.to = filters.endDate;
                if (selectedParty) {
                    params.party = selectedParty;
                    params.customer = selectedParty;
                }
                const response = await api.get('/parties/reports/receivables', { params });
                if (response.data && response.data.data) {
                    setReportData(response.data.data);
                    toast.success('Receivables report generated');
                }
            } else if (reportType === 'damaged_goods') {
                const data = await fetchItems({ limit: 5000 });
                if (data && data.items) {
                    const damagedItems = data.items.filter(item => item.damagedQuantity > 0);
                    setReportData(damagedItems);
                    toast.success('Damaged Goods report generated');
                }
            } else if (reportType === 'detailed_ledger') {
                if (!selectedParty) {
                    toast.error('Please select a customer/party first');
                    return;
                }
                const params = {};
                if (filters.startDate) params.from = filters.startDate;
                if (filters.endDate) params.to = filters.endDate;
                
                let response;
                try {
                    response = await api.get(`/parties/${selectedParty}/statement`, { params });
                } catch {
                    response = await api.get(`/customers/${selectedParty}/statement`, { params });
                }
                if (response.data && response.data.data) {
                    setReportData(response.data.data.entries || []);
                    setSummary(response.data.data); // Stores party/customer, summary info
                    toast.success('Detailed Ledger generated');
                }
            } else if (reportType === 'returns') {
                const data = await fetchTransactions({ ...filters, type: 'return', limit: 5000 });
                if (data && data.transactions) {
                    setReportData(data.transactions);
                    toast.success('Stock Returns report generated');
                }
            } else if (reportType === 'item_history') {
                if (!selectedItem) {
                    toast.error('Please select an item first');
                    return;
                }
                const response = await api.get(`/items/${selectedItem}/history`);
                if (response.data && response.data.data) {
                    // Combine purchases and sales for the export, but for UI we might want to store the whole object or an array. Let's store an array of both, with a type field.
                    const { purchases, sales } = response.data.data;
                    const combined = [
                        ...purchases.map(p => ({ ...p, type: 'Purchase' })),
                        ...sales.map(s => ({ ...s, type: 'Sale' }))
                    ].sort((a, b) => new Date(b.date) - new Date(a.date));
                    
                    setReportData(combined);
                    toast.success('Item History report generated');
                }
            }
        } catch (error) {
            toast.error('Failed to generate report');
        } finally {
            setLoading(false);
        }
    };

    const handleExport = () => {
        if (reportData.length === 0) {
            toast.error('No data to export');
            return;
        }

        let exportData = [];
        if (reportType === 'stock') {
            exportData = reportData.map(item => ({
                'Item Name': item.name,
                'Category': item.category?.name || 'N/A',
                'Stock Quantity': item.quantity,
                'Total SqFt': item.totalSqFt || 0,
                'Purchase Price': formatCurrency(item.purchasePrice || 0),
                'Selling Price': formatCurrency(item.price || 0),
                'Total Value (Purchase)': formatCurrency((item.quantity || 0) * (item.purchasePrice || 0))
            }));
        } else if (reportType === 'inward') {
            exportData = reportData.map(transaction => ({
                'Date': formatDateTime(transaction.createdAt),
                'Item': transaction.item?.name || 'N/A',
                'Quantity': transaction.quantity,
                'Reason / Supplier': transaction.reason || 'N/A',
                'Received By': transaction.user?.name || 'N/A',
            }));
        } else if (reportType === 'sales') {
            exportData = reportData.map(order => {
                const netAmount = (order.totalAmount || 0) - (order.oldBalance || 0) + (order.advanceAmount || 0);
                return {
                    'Date': formatDateTime(order.orderDate),
                    'Order No': order.orderNumber,
                    'Customer': order.customer?.companyName || order.customer?.name || 'N/A',
                    'Net Amount': formatCurrency(netAmount),
                    'Status': order.status,
                    'Sales Rep': order.user?.name || 'System'
                };
            });
        } else if (reportType === 'performance') {
            exportData = reportData.map(user => ({
                'Sales Person': user.name,
                'Total Bills Created': user.orderCount,
                'Total Sales Amount': formatCurrency(user.totalAmount)
            }));
        } else if (reportType === 'daywise_receivables') {
            reportData.forEach(cust => {
                cust.pendingBills.forEach(bill => {
                    exportData.push({
                        'Customer': cust.name,
                        'Ref No': bill.refNumber,
                        'Pending Amount': bill.pendingAmount,
                        'Due Date': new Date(bill.date).toLocaleDateString(),
                        'OS Days': bill.osDays
                    });
                });
            });
        } else if (reportType === 'detailed_ledger') {
            exportData = reportData.map(entry => ({
                'Date': new Date(entry.date).toLocaleDateString(),
                'Ref No': entry.refNumber || '',
                'Type': entry.type,
                'Particulars': entry.description,
                'Debit': entry.debit || 0,
                'Credit': entry.credit || 0,
                'Balance': entry.balance
            }));
        } else if (reportType === 'damaged_goods') {
            exportData = reportData.map(item => ({
                'Item Name': item.name,
                'Category': item.category?.name || 'N/A',
                'Damaged Quantity': item.damagedQuantity,
                'Purchase Price': formatCurrency(item.purchasePrice || 0),
                'Total Damaged Value': formatCurrency((item.damagedQuantity || 0) * (item.purchasePrice || item.price || 0))
            }));
        } else if (reportType === 'returns') {
            exportData = reportData.map(tx => ({
                'Date': formatDateTime(tx.createdAt),
                'Entity': tx.party?.companyName || tx.party?.name || tx.customer?.companyName || tx.customer?.name || tx.vendor?.companyName || tx.vendor?.name || 'Unknown',
                'Type': tx.returnType,
                'Item': tx.item?.name || 'N/A',
                'Quantity': tx.quantity,
                'Rate': formatCurrency(tx.rate || 0),
                'Amount': formatCurrency((tx.quantity || 0) * (tx.rate || 0)),
                'Reason': tx.reason || 'N/A'
            }));
        } else if (reportType === 'item_history') {
            exportData = reportData.map(tx => ({
                'Date': formatDateTime(tx.date),
                'Type': tx.type,
                'Party': tx.partyName,
                'Bill / Ref No': tx.billNumber,
                'Quantity': tx.quantity,
                'Rate': formatCurrency(tx.rate || 0),
                'Total': formatCurrency((tx.quantity || 0) * (tx.rate || 0))
            }));
        }

        exportToCSV(exportData, `report-${reportType}-${new Date().toISOString().split('T')[0]}`);
        toast.success(`${reportType} report exported`);
    };

    const handlePrintRow = async (tx) => {
        try {
            const toastId = toast.loading('Loading bill...');
            if (tx.type === 'Sale') {
                const res = await api.get(`/sales-orders?limit=5000`);
                const order = (res.data.data?.orders || res.data.orders || []).find(o => String(o._id) === String(tx.id));
                if (order) {
                    printDocument(order, billingSettings, 'invoice');
                    toast.dismiss(toastId);
                } else {
                    toast.error('Bill not found', { id: toastId });
                }
            } else {
                const res = await api.get(`/purchase-orders?limit=5000`);
                const order = (res.data.data?.orders || res.data.orders || []).find(o => String(o._id) === String(tx.id));
                if (order) {
                    executePrint(generatePurchaseOrderHtml(order, billingSettings));
                    toast.dismiss(toastId);
                } else {
                    toast.error('Bill not found', { id: toastId });
                }
            }
        } catch (error) {
            toast.dismiss();
            toast.error('Failed to print bill');
            console.error('Print Error:', error);
        }
    };

    const handlePrintTally = () => {
        if (reportData.length === 0) {
            toast.error('No data to print');
            return;
        }
        if (reportType === 'daywise_receivables') {
            printTallyReceivables(reportData);
        } else if (reportType === 'detailed_ledger' && summary) {
            printTallyLedger(summary.party || summary.customer, reportData, summary.summary);
        }
    };

    const handlePrintReport = () => {
        if (!reportData || reportData.length === 0) {
            toast.error('No data to print');
            return;
        }

        const companyName = billingSettings?.companyName || 'Inventory Suite';
        const address = [billingSettings?.address, billingSettings?.city, billingSettings?.state].filter(Boolean).join(', ');
        const phone = [billingSettings?.phone1, billingSettings?.phone2].filter(Boolean).join(' / ');
        const gst = billingSettings?.gstNumber ? `GSTIN: ${billingSettings.gstNumber}` : '';
        const reportTitle = navButtons.find(b => b.id === reportType)?.label?.replace(/[^a-zA-Z\s/]/g, '').trim() || 'Report';
        const printDate = new Date().toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' });
        const dateRange = (filters.startDate || filters.endDate)
            ? `Period: ${filters.startDate || 'Beginning'} to ${filters.endDate || 'Present'}`
            : '';

        let tableHtml = '';

        if (reportType === 'stock') {
            const totalQty = reportData.reduce((s, i) => s + (i.quantity || 0), 0);
            const totalVal = reportData.reduce((s, i) => s + ((i.quantity || 0) * (i.purchasePrice || i.price || 0)), 0);
            tableHtml = `
                <thead>
                    <tr>
                        <th style="width: 35px; text-align: center;">#</th>
                        <th>Item Name</th>
                        <th>Category</th>
                        <th style="text-align: center;">Stock Qty</th>
                        <th style="text-align: right;">Rate (₹)</th>
                        <th style="text-align: right;">Total Value (₹)</th>
                    </tr>
                </thead>
                <tbody>
                    ${reportData.map((item, idx) => `
                        <tr>
                            <td style="text-align: center;">${idx + 1}</td>
                            <td><b>${item.name || '-'}</b>${item.sku ? `<br/><small style="color: #64748b;">SKU: ${item.sku}</small>` : ''}</td>
                            <td>${item.category?.name || '-'}</td>
                            <td style="text-align: center; font-weight: bold;">${item.quantity ?? 0} ${item.unit || ''}</td>
                            <td style="text-align: right;">${(item.purchasePrice || item.price || 0).toLocaleString('en-IN', { minimumFractionDigits: 2 })}</td>
                            <td style="text-align: right; font-weight: bold;">${((item.quantity || 0) * (item.purchasePrice || item.price || 0)).toLocaleString('en-IN', { minimumFractionDigits: 2 })}</td>
                        </tr>
                    `).join('')}
                </tbody>
                <tfoot>
                    <tr style="background: #f1f5f9; font-weight: bold;">
                        <td colspan="3" style="text-align: right;">TOTAL:</td>
                        <td style="text-align: center;">${totalQty}</td>
                        <td></td>
                        <td style="text-align: right; color: #0f766e;">₹${totalVal.toLocaleString('en-IN', { minimumFractionDigits: 2 })}</td>
                    </tr>
                </tfoot>
            `;
        } else if (reportType === 'inward') {
            const totalQty = reportData.reduce((s, t) => s + (t.quantity || 0), 0);
            tableHtml = `
                <thead>
                    <tr>
                        <th style="width: 35px; text-align: center;">#</th>
                        <th>Date & Time</th>
                        <th>Item</th>
                        <th style="text-align: center;">Quantity</th>
                        <th>Supplier / Reason</th>
                    </tr>
                </thead>
                <tbody>
                    ${reportData.map((t, idx) => `
                        <tr>
                            <td style="text-align: center;">${idx + 1}</td>
                            <td>${new Date(t.createdAt).toLocaleString('en-IN')}</td>
                            <td><b>${t.item?.name || 'N/A'}</b></td>
                            <td style="text-align: center; font-weight: bold; color: #16a34a;">+${t.quantity}</td>
                            <td>${t.reason || '-'}</td>
                        </tr>
                    `).join('')}
                </tbody>
                <tfoot>
                    <tr style="background: #f1f5f9; font-weight: bold;">
                        <td colspan="3" style="text-align: right;">TOTAL INWARD:</td>
                        <td style="text-align: center; color: #16a34a;">+${totalQty}</td>
                        <td></td>
                    </tr>
                </tfoot>
            `;
        } else if (reportType === 'sales') {
            const totalSales = reportData.reduce((sum, order) => sum + ((order.totalAmount || 0) - (order.oldBalance || 0) + (order.advanceAmount || 0)), 0);
            tableHtml = `
                <thead>
                    <tr>
                        <th style="width: 35px; text-align: center;">#</th>
                        <th>Date</th>
                        <th>Order #</th>
                        <th>Customer / Party</th>
                        <th style="text-align: right;">Net Amount (₹)</th>
                    </tr>
                </thead>
                <tbody>
                    ${reportData.map((order, idx) => {
                        const net = (order.totalAmount || 0) - (order.oldBalance || 0) + (order.advanceAmount || 0);
                        const custName = order.party?.companyName || order.party?.name || order.customer?.companyName || order.customer?.name || '-';
                        return `
                            <tr>
                                <td style="text-align: center;">${idx + 1}</td>
                                <td>${new Date(order.orderDate).toLocaleDateString('en-IN')}</td>
                                <td><b>${order.orderNumber}</b></td>
                                <td>${custName}</td>
                                <td style="text-align: right; font-weight: bold;">₹${net.toLocaleString('en-IN', { minimumFractionDigits: 2 })}</td>
                            </tr>
                        `;
                    }).join('')}
                </tbody>
                <tfoot>
                    <tr style="background: #f1f5f9; font-weight: bold;">
                        <td colspan="4" style="text-align: right;">TOTAL SALES:</td>
                        <td style="text-align: right; color: #4338ca;">₹${totalSales.toLocaleString('en-IN', { minimumFractionDigits: 2 })}</td>
                    </tr>
                </tfoot>
            `;
        } else if (reportType === 'damaged_goods') {
            const totalQty = reportData.reduce((s, i) => s + (i.damagedQuantity || 0), 0);
            const totalVal = reportData.reduce((s, i) => s + ((i.damagedQuantity || 0) * (i.purchasePrice || i.price || 0)), 0);
            tableHtml = `
                <thead>
                    <tr>
                        <th style="width: 35px; text-align: center;">#</th>
                        <th>Item Name</th>
                        <th>Category</th>
                        <th style="text-align: center;">Damaged Qty</th>
                        <th style="text-align: right;">Loss Value (₹)</th>
                    </tr>
                </thead>
                <tbody>
                    ${reportData.map((item, idx) => `
                        <tr>
                            <td style="text-align: center;">${idx + 1}</td>
                            <td><b>${item.name || '-'}</b></td>
                            <td>${item.category?.name || '-'}</td>
                            <td style="text-align: center; font-weight: bold; color: #dc2626;">${item.damagedQuantity} ${item.unit || ''}</td>
                            <td style="text-align: right; font-weight: bold; color: #dc2626;">₹${((item.damagedQuantity || 0) * (item.purchasePrice || item.price || 0)).toLocaleString('en-IN', { minimumFractionDigits: 2 })}</td>
                        </tr>
                    `).join('')}
                </tbody>
                <tfoot>
                    <tr style="background: #fef2f2; font-weight: bold; color: #dc2626;">
                        <td colspan="3" style="text-align: right;">TOTAL DAMAGE:</td>
                        <td style="text-align: center;">${totalQty}</td>
                        <td style="text-align: right;">₹${totalVal.toLocaleString('en-IN', { minimumFractionDigits: 2 })}</td>
                    </tr>
                </tfoot>
            `;
        } else if (reportType === 'returns') {
            const totalAmt = reportData.reduce((s, t) => s + ((t.quantity || 0) * (t.rate || 0)), 0);
            tableHtml = `
                <thead>
                    <tr>
                        <th style="width: 35px; text-align: center;">#</th>
                        <th>Date & Time</th>
                        <th>Entity</th>
                        <th>Item</th>
                        <th style="text-align: center;">Qty</th>
                        <th style="text-align: right;">Rate (₹)</th>
                        <th style="text-align: right;">Amount (₹)</th>
                    </tr>
                </thead>
                <tbody>
                    ${reportData.map((t, idx) => `
                        <tr>
                            <td style="text-align: center;">${idx + 1}</td>
                            <td>${new Date(t.createdAt).toLocaleString('en-IN')}</td>
                            <td><b>${t.party?.companyName || t.party?.name || t.customer?.companyName || t.customer?.name || t.vendor?.companyName || t.vendor?.name || '-'}</b></td>
                            <td>${t.item?.name || 'N/A'}</td>
                            <td style="text-align: center; font-weight: bold;">${t.quantity}</td>
                            <td style="text-align: right;">₹${(t.rate || 0).toLocaleString('en-IN', { minimumFractionDigits: 2 })}</td>
                            <td style="text-align: right; font-weight: bold;">₹${((t.quantity || 0) * (t.rate || 0)).toLocaleString('en-IN', { minimumFractionDigits: 2 })}</td>
                        </tr>
                    `).join('')}
                </tbody>
                <tfoot>
                    <tr style="background: #f1f5f9; font-weight: bold;">
                        <td colspan="6" style="text-align: right;">TOTAL RETURNS:</td>
                        <td style="text-align: right; color: #7c3aed;">₹${totalAmt.toLocaleString('en-IN', { minimumFractionDigits: 2 })}</td>
                    </tr>
                </tfoot>
            `;
        } else if (reportType === 'performance') {
            tableHtml = `
                <thead>
                    <tr>
                        <th style="width: 35px; text-align: center;">#</th>
                        <th>Sales Representative</th>
                        <th style="text-align: center;">Invoices Count</th>
                        <th style="text-align: right;">Invoice Amount (₹)</th>
                        <th style="text-align: center;">Quotations Count</th>
                        <th style="text-align: right;">Quotation Amount (₹)</th>
                    </tr>
                </thead>
                <tbody>
                    ${reportData.map((u, idx) => `
                        <tr>
                            <td style="text-align: center;">${idx + 1}</td>
                            <td><b>${u.name}</b></td>
                            <td style="text-align: center;">${u.invoiceCount}</td>
                            <td style="text-align: right; font-weight: bold; color: #16a34a;">₹${u.invoiceAmount.toLocaleString('en-IN', { minimumFractionDigits: 2 })}</td>
                            <td style="text-align: center;">${u.quotationCount}</td>
                            <td style="text-align: right; font-weight: bold; color: #ea580c;">₹${u.quotationAmount.toLocaleString('en-IN', { minimumFractionDigits: 2 })}</td>
                        </tr>
                    `).join('')}
                </tbody>
            `;
        } else if (reportType === 'item_history') {
            tableHtml = `
                <thead>
                    <tr>
                        <th style="width: 35px; text-align: center;">#</th>
                        <th>Date</th>
                        <th>Type</th>
                        <th>Party</th>
                        <th>Bill / Ref No</th>
                        <th style="text-align: center;">Qty</th>
                        <th style="text-align: right;">Rate (₹)</th>
                    </tr>
                </thead>
                <tbody>
                    ${reportData.map((tx, idx) => `
                        <tr>
                            <td style="text-align: center;">${idx + 1}</td>
                            <td>${new Date(tx.date).toLocaleDateString('en-IN')}</td>
                            <td><span style="font-weight: bold; text-transform: uppercase;">${tx.type}</span></td>
                            <td><b>${tx.partyName || '-'}</b></td>
                            <td>${tx.billNumber || '-'}</td>
                            <td style="text-align: center; font-weight: bold;">${tx.quantity}</td>
                            <td style="text-align: right;">₹${(tx.rate || 0).toLocaleString('en-IN', { minimumFractionDigits: 2 })}</td>
                        </tr>
                    `).join('')}
                </tbody>
            `;
        } else if (reportType === 'daywise_receivables') {
            printTallyReceivables(reportData);
            return;
        } else if (reportType === 'detailed_ledger' && summary) {
            printTallyLedger(summary.party || summary.customer, reportData, summary.summary);
            return;
        }

        const html = `<!DOCTYPE html>
<html>
<head>
    <meta charset="utf-8">
    <title>${reportTitle} - ${companyName}</title>
    <style>
        @page { size: A4 portrait; margin: 12mm 10mm; }
        body { font-family: 'Segoe UI', Tahoma, Geneva, Verdana, sans-serif; font-size: 11px; color: #1e293b; margin: 0; padding: 14px; }
        .header { border-bottom: 2px solid #0f172a; padding-bottom: 8px; margin-bottom: 12px; }
        .company-name { font-size: 20px; font-weight: 800; text-transform: uppercase; letter-spacing: 0.5px; color: #0f172a; }
        .company-info { font-size: 10px; color: #64748b; margin-top: 3px; line-height: 1.4; }
        .report-header { display: flex; justify-content: space-between; align-items: flex-end; margin-bottom: 12px; padding: 8px 10px; background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 6px; }
        .report-title { font-size: 14px; font-weight: 800; text-transform: uppercase; color: #0f172a; letter-spacing: 0.5px; }
        .report-meta { font-size: 10px; color: #64748b; text-align: right; }
        table { width: 100%; border-collapse: collapse; font-size: 10px; margin-top: 4px; }
        th { background: #f1f5f9; color: #334155; font-weight: 700; text-transform: uppercase; font-size: 9px; letter-spacing: 0.5px; padding: 7px 8px; border: 1px solid #cbd5e1; text-align: left; }
        td { padding: 6px 8px; border: 1px solid #e2e8f0; }
        tr:nth-child(even) { background: #fafafa; }
        .footer { margin-top: 16px; font-size: 9px; color: #94a3b8; text-align: center; border-top: 1px solid #e2e8f0; padding-top: 8px; }
        @media print {
            body { padding: 0; }
            .header { border-color: #000; }
            th { background: #f1f5f9 !important; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
            tr { page-break-inside: avoid; }
        }
    </style>
</head>
<body>
    <div class="header">
        <div class="company-name">${companyName}</div>
        <div class="company-info">
            ${address ? `<div>${address}</div>` : ''}
            <div>${phone ? `Phone: ${phone}` : ''} ${gst ? ` | ${gst}` : ''}</div>
        </div>
    </div>
    <div class="report-header">
        <div>
            <div class="report-title">${reportTitle}</div>
            ${dateRange ? `<div style="font-size: 10px; color: #64748b; margin-top: 2px;">${dateRange}</div>` : ''}
        </div>
        <div class="report-meta">
            <div>Printed: ${printDate}</div>
            <div>Records: ${reportData.length}</div>
        </div>
    </div>
    <table>
        ${tableHtml}
    </table>
    <div class="footer">
        Generated by ${companyName} Inventory Suite on ${printDate}
    </div>
</body>
</html>`;

        executePrint(html);
    };

    const renderTable = () => {
        if (reportType === 'stock') {
            return (
                <div className="overflow-x-auto">
                    <table className="min-w-full">
                        <thead className="bg-white border-b border-gray-100">
                            <tr>
                                <th className="px-3 py-2 sm:px-6 sm:py-4 text-left text-[9px] sm:text-[10px] font-black text-gray-400 uppercase tracking-widest whitespace-nowrap">Item</th>
                                <th className="px-3 py-2 sm:px-6 sm:py-4 text-center text-[9px] sm:text-[10px] font-black text-gray-400 uppercase tracking-widest whitespace-nowrap">Qty</th>
                                <th className="px-3 py-2 sm:px-6 sm:py-4 text-right text-[9px] sm:text-[10px] font-black text-gray-400 uppercase tracking-widest whitespace-nowrap">Total Value</th>
                            </tr>
                        </thead>
                        <tbody className="divide-y divide-gray-50 font-medium">
                            {reportData.map((item) => (
                                <tr key={item._id} className="hover:bg-gray-50/50">
                                    <td className="px-3 py-2 sm:px-6 sm:py-4 whitespace-nowrap text-[11px] sm:text-xs font-bold text-gray-900">{item.name}<br/><span className="text-[9px] sm:text-[10px] font-normal text-gray-400">{item.category?.name || 'N/A'}</span></td>
                                    <td className="px-3 py-2 sm:px-6 sm:py-4 whitespace-nowrap text-center text-[11px] sm:text-xs font-black text-gray-900">{item.quantity} <span className="text-[8px] sm:text-[9px] font-bold text-gray-400">{item.unit || ''}</span></td>
                                    <td className="px-3 py-2 sm:px-6 sm:py-4 whitespace-nowrap text-right text-[11px] sm:text-xs text-gray-900 font-bold">{formatCurrency((item.quantity || 0) * (item.purchasePrice || item.price || 0))}</td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            );
        } else if (reportType === 'inward') {
            return (
                <div className="overflow-x-auto">
                    <table className="min-w-full">
                        <thead className="bg-white border-b border-gray-100">
                            <tr>
                                <th className="px-3 py-2 sm:px-6 sm:py-4 text-left text-[9px] sm:text-[10px] font-black text-gray-400 uppercase tracking-widest whitespace-nowrap">Date</th>
                                <th className="px-3 py-2 sm:px-6 sm:py-4 text-left text-[9px] sm:text-[10px] font-black text-gray-400 uppercase tracking-widest whitespace-nowrap">Item</th>
                                <th className="px-3 py-2 sm:px-6 sm:py-4 text-left text-[9px] sm:text-[10px] font-black text-gray-400 uppercase tracking-widest whitespace-nowrap">Qty</th>
                                <th className="px-3 py-2 sm:px-6 sm:py-4 text-left text-[9px] sm:text-[10px] font-black text-gray-400 uppercase tracking-widest whitespace-nowrap">Supplier/Reason</th>
                            </tr>
                        </thead>
                        <tbody className="divide-y divide-gray-50 font-medium">
                            {reportData.map((t) => (
                                <tr key={t._id} className="hover:bg-gray-50/50">
                                    <td className="px-3 py-2 sm:px-6 sm:py-4 whitespace-nowrap text-[11px] sm:text-xs text-gray-900">{formatDateTime(t.createdAt)}</td>
                                    <td className="px-3 py-2 sm:px-6 sm:py-4 whitespace-nowrap text-[11px] sm:text-xs font-bold text-gray-900">{t.item?.name || 'N/A'}</td>
                                    <td className="px-3 py-2 sm:px-6 sm:py-4 whitespace-nowrap text-[11px] sm:text-xs font-black text-green-600">+{t.quantity}</td>
                                    <td className="px-3 py-2 sm:px-6 sm:py-4 whitespace-nowrap text-[11px] sm:text-xs text-gray-600">{t.reason || '-'}</td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            );
        } else if (reportType === 'sales') {
            return (
                <div className="overflow-x-auto">
                    <table className="min-w-full">
                        <thead className="bg-white border-b border-gray-100">
                            <tr>
                                <th className="px-3 py-2 sm:px-6 sm:py-4 text-left text-[9px] sm:text-[10px] font-black text-gray-400 uppercase tracking-widest whitespace-nowrap">Date</th>
                                <th className="px-3 py-2 sm:px-6 sm:py-4 text-left text-[9px] sm:text-[10px] font-black text-gray-400 uppercase tracking-widest whitespace-nowrap">Order #</th>
                                <th className="px-3 py-2 sm:px-6 sm:py-4 text-left text-[9px] sm:text-[10px] font-black text-gray-400 uppercase tracking-widest whitespace-nowrap">Customer</th>
                                <th className="px-3 py-2 sm:px-6 sm:py-4 text-right text-[9px] sm:text-[10px] font-black text-gray-400 uppercase tracking-widest whitespace-nowrap">Net Amount</th>
                            </tr>
                        </thead>
                        <tbody className="divide-y divide-gray-50 font-medium">
                            {reportData.map((order) => {
                                const netAmount = (order.totalAmount || 0) - (order.oldBalance || 0) + (order.advanceAmount || 0);
                                return (
                                    <tr key={order._id} className="hover:bg-gray-50/50">
                                        <td className="px-3 py-2 sm:px-6 sm:py-4 whitespace-nowrap text-[11px] sm:text-xs text-gray-900">{new Date(order.orderDate).toLocaleDateString()}</td>
                                        <td className="px-3 py-2 sm:px-6 sm:py-4 whitespace-nowrap text-[11px] sm:text-xs font-bold text-primary-600">{order.orderNumber}</td>
                                        <td className="px-3 py-2 sm:px-6 sm:py-4 whitespace-nowrap text-[11px] sm:text-xs text-gray-800">{order.customer?.companyName || order.customer?.name || '-'}</td>
                                        <td className="px-3 py-2 sm:px-6 sm:py-4 whitespace-nowrap text-[11px] sm:text-xs font-black text-gray-900 text-right">{formatCurrency(netAmount)}</td>
                                    </tr>
                                );
                            })}
                            <tr className="bg-gray-50/80 border-t-2 border-gray-200">
                                <td colSpan="3" className="px-3 py-2 sm:px-6 sm:py-4 whitespace-nowrap text-[11px] sm:text-xs font-black text-gray-700 text-right uppercase tracking-widest">
                                    Total Sales Amount
                                </td>
                                <td className="px-3 py-2 sm:px-6 sm:py-4 whitespace-nowrap text-[12px] sm:text-sm font-black text-primary-600 text-right">
                                    {formatCurrency(reportData.reduce((sum, order) => sum + ((order.totalAmount || 0) - (order.oldBalance || 0) + (order.advanceAmount || 0)), 0))}
                                </td>
                            </tr>
                        </tbody>
                    </table>
                </div>
            );
        } else if (reportType === 'performance') {
            return (
                <div className="p-6 grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-6">
                    {reportData.map((user, idx) => (
                        <div key={idx} onClick={() => setSelectedUser(user)} className="cursor-pointer bg-gray-50/50 border border-gray-100 p-6 rounded-2xl space-y-3 relative overflow-hidden group hover:border-primary-300 transition-all hover:shadow-md">
                            <div className="absolute top-0 right-0 w-16 h-16 bg-primary-600/5 rounded-bl-full -mr-4 -mt-4 transition-all group-hover:scale-150"></div>
                            <div className="flex justify-between items-start relative">
                                <div>
                                    <p className="text-[10px] font-black text-gray-400 uppercase tracking-widest">Representative</p>
                                    <p className="text-xl font-black text-gray-800">{user.name}</p>
                                </div>
                                <span className="text-2xl">🎖️</span>
                            </div>
                            <div className="grid grid-cols-2 gap-y-4 gap-x-2 relative">
                                <div>
                                    <p className="text-[9px] font-black text-gray-400 uppercase">Invoices ({user.invoiceCount})</p>
                                    <p className="text-base font-black text-emerald-600">{formatCurrency(user.invoiceAmount)}</p>
                                </div>
                                <div>
                                    <p className="text-[9px] font-black text-gray-400 uppercase">Quotations ({user.quotationCount})</p>
                                    <p className="text-base font-black text-orange-500">{formatCurrency(user.quotationAmount)}</p>
                                </div>
                            </div>
                        </div>
                    ))}
                </div>
            );
        } else if (reportType === 'daywise_receivables') {
            return (
                <div className="p-6 space-y-8">
                    {reportData.map(cust => (
                        <div key={cust.customerId} className="border border-gray-200 rounded-lg overflow-hidden shadow-sm">
                            <div className="bg-gray-50 px-4 py-3 flex justify-between items-center border-b border-gray-200">
                                <div>
                                    <h3 className="font-black text-gray-800 uppercase text-xs tracking-wider">{cust.name}</h3>
                                    <p className="text-[10px] text-gray-500 mt-1">{cust.contact || ''}</p>
                                </div>
                                <div className="text-right">
                                    <p className="text-[10px] font-bold text-gray-400 uppercase">Total Pending</p>
                                    <p className="font-black text-red-600 text-sm">{formatCurrency(cust.totalPending)}</p>
                                </div>
                            </div>
                            <div className="overflow-x-auto">
                                <table className="min-w-full">
                                    <thead className="bg-white border-b border-gray-100">
                                        <tr>
                                            <th className="px-3 py-2 sm:px-6 sm:py-3 text-left text-[9px] sm:text-[10px] font-black text-gray-400 uppercase tracking-widest whitespace-nowrap">Ref No</th>
                                            <th className="px-3 py-2 sm:px-6 sm:py-3 text-right text-[9px] sm:text-[10px] font-black text-gray-400 uppercase tracking-widest whitespace-nowrap">Pending Amt</th>
                                            <th className="px-3 py-2 sm:px-6 sm:py-3 text-center text-[9px] sm:text-[10px] font-black text-gray-400 uppercase tracking-widest whitespace-nowrap">Due Date</th>
                                            <th className="px-3 py-2 sm:px-6 sm:py-3 text-center text-[9px] sm:text-[10px] font-black text-gray-400 uppercase tracking-widest whitespace-nowrap">OS Days</th>
                                        </tr>
                                    </thead>
                                    <tbody className="divide-y divide-gray-50 bg-white">
                                        {cust.pendingBills.map((bill, i) => (
                                            <tr key={i} className="hover:bg-gray-50/50">
                                                <td className="px-3 py-2 sm:px-6 sm:py-2 text-[11px] sm:text-xs font-bold text-gray-700 whitespace-nowrap">{bill.refNumber}</td>
                                                <td className="px-3 py-2 sm:px-6 sm:py-2 text-right text-[11px] sm:text-xs font-black text-red-600 whitespace-nowrap">{formatCurrency(bill.pendingAmount)}</td>
                                                <td className="px-3 py-2 sm:px-6 sm:py-2 text-center text-[11px] sm:text-xs text-gray-600 whitespace-nowrap">{new Date(bill.date).toLocaleDateString()}</td>
                                                <td className="px-3 py-2 sm:px-6 sm:py-2 text-center text-[11px] sm:text-xs font-bold text-gray-800 whitespace-nowrap">{bill.osDays}</td>
                                            </tr>
                                        ))}
                                    </tbody>
                                </table>
                            </div>
                        </div>
                    ))}
                </div>
            );
        } else if (reportType === 'detailed_ledger') {
            const groupedReportData = [];
            let currentGroup = null;

            (reportData || []).forEach((entry) => {
                const dateStr = entry.date ? new Date(entry.date).toDateString() : '';
                const isRefund = entry.description && (entry.description.includes('Refund') || entry.description.includes('Return'));
                
                if (isRefund && entry.refNumber) {
                    if (currentGroup && currentGroup.refNumber === entry.refNumber && currentGroup.dateStr === dateStr) {
                        currentGroup.credit += entry.credit || 0;
                        currentGroup.debit += entry.debit || 0;
                        currentGroup.balance = entry.balance;
                    } else {
                        if (currentGroup) groupedReportData.push(currentGroup);
                        currentGroup = { ...entry, isGroup: true, dateStr, description: `Grouped Refund (Ref: ${entry.refNumber})` };
                    }
                } else {
                    if (currentGroup) {
                        groupedReportData.push(currentGroup);
                        currentGroup = null;
                    }
                    groupedReportData.push(entry);
                }
            });
            if (currentGroup) groupedReportData.push(currentGroup);

            return (
                <div className="overflow-x-auto">
                    <table className="min-w-full">
                        <thead className="bg-white border-b border-gray-100">
                            <tr>
                                <th className="px-3 py-2 sm:px-6 sm:py-4 text-left text-[9px] sm:text-[10px] font-black text-gray-400 uppercase tracking-widest whitespace-nowrap">Date</th>
                                <th className="px-3 py-2 sm:px-6 sm:py-4 text-left text-[9px] sm:text-[10px] font-black text-gray-400 uppercase tracking-widest whitespace-nowrap">Particulars</th>
                                <th className="px-3 py-2 sm:px-6 sm:py-4 text-left text-[9px] sm:text-[10px] font-black text-gray-400 uppercase tracking-widest whitespace-nowrap">Ref No</th>
                                <th className="px-3 py-2 sm:px-6 sm:py-4 text-right text-[9px] sm:text-[10px] font-black text-gray-400 uppercase tracking-widest whitespace-nowrap">Debit</th>
                                <th className="px-3 py-2 sm:px-6 sm:py-4 text-right text-[9px] sm:text-[10px] font-black text-gray-400 uppercase tracking-widest whitespace-nowrap">Credit</th>
                                <th className="px-3 py-2 sm:px-6 sm:py-4 text-right text-[9px] sm:text-[10px] font-black text-gray-400 uppercase tracking-widest whitespace-nowrap">Balance</th>
                            </tr>
                        </thead>
                        <tbody className="divide-y divide-gray-50 font-medium">
                            {groupedReportData.map((entry, idx) => (
                                <tr key={idx} className="hover:bg-gray-50/50">
                                    <td className="px-3 py-2 sm:px-6 sm:py-3 whitespace-nowrap text-[11px] sm:text-xs text-gray-900">{entry.date ? new Date(entry.date).toLocaleDateString() : '-'}</td>
                                    <td className="px-3 py-2 sm:px-6 sm:py-3 text-[11px] sm:text-xs text-gray-800">{entry.description || '-'}</td>
                                    <td className="px-3 py-2 sm:px-6 sm:py-3 whitespace-nowrap text-[11px] sm:text-xs font-mono text-gray-600">{entry.refNumber || '-'}</td>
                                    <td className="px-3 py-2 sm:px-6 sm:py-3 whitespace-nowrap text-[11px] sm:text-xs font-bold text-red-600 text-right">{entry.debit ? formatCurrency(entry.debit) : ''}</td>
                                    <td className="px-3 py-2 sm:px-6 sm:py-3 whitespace-nowrap text-[11px] sm:text-xs font-bold text-emerald-600 text-right">{entry.credit ? formatCurrency(entry.credit) : ''}</td>
                                    <td className="px-3 py-2 sm:px-6 sm:py-3 whitespace-nowrap text-[11px] sm:text-xs font-black text-gray-900 text-right">{formatCurrency(Math.abs(entry.balance || 0))} {(entry.balance || 0) >= 0 ? 'Dr' : 'Cr'}</td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            );
        } else if (reportType === 'damaged_goods') {
            return (
                <div className="overflow-x-auto">
                    <table className="min-w-full">
                        <thead className="bg-white border-b border-gray-100">
                            <tr>
                                <th className="px-3 py-2 sm:px-6 sm:py-4 text-left text-[9px] sm:text-[10px] font-black text-gray-400 uppercase tracking-widest whitespace-nowrap">Item</th>
                                <th className="px-3 py-2 sm:px-6 sm:py-4 text-center text-[9px] sm:text-[10px] font-black text-gray-400 uppercase tracking-widest whitespace-nowrap">Damaged Qty</th>
                                <th className="px-3 py-2 sm:px-6 sm:py-4 text-right text-[9px] sm:text-[10px] font-black text-gray-400 uppercase tracking-widest whitespace-nowrap">Damaged Value</th>
                            </tr>
                        </thead>
                        <tbody className="divide-y divide-gray-50 font-medium">
                            {reportData.map((item) => (
                                <tr key={item._id} className="hover:bg-red-50/50">
                                    <td className="px-3 py-2 sm:px-6 sm:py-4 whitespace-nowrap text-[11px] sm:text-xs font-bold text-gray-900">{item.name}<br/><span className="text-[9px] sm:text-[10px] font-normal text-gray-400">{item.category?.name || 'N/A'}</span></td>
                                    <td className="px-3 py-2 sm:px-6 sm:py-4 whitespace-nowrap text-center text-[11px] sm:text-xs font-black text-red-600">{item.damagedQuantity} <span className="text-[8px] sm:text-[9px] font-bold text-gray-400">{item.unit || ''}</span></td>
                                    <td className="px-3 py-2 sm:px-6 sm:py-4 whitespace-nowrap text-right text-[11px] sm:text-xs text-red-700 font-bold">{formatCurrency((item.damagedQuantity || 0) * (item.purchasePrice || item.price || 0))}</td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            );
        } else if (reportType === 'returns') {
            return (
                <div className="overflow-x-auto">
                    <table className="min-w-full">
                        <thead className="bg-white border-b border-gray-100">
                            <tr>
                                <th className="px-3 py-2 sm:px-6 sm:py-4 text-left text-[9px] sm:text-[10px] font-black text-gray-400 uppercase tracking-widest whitespace-nowrap">Date</th>
                                <th className="px-3 py-2 sm:px-6 sm:py-4 text-left text-[9px] sm:text-[10px] font-black text-gray-400 uppercase tracking-widest whitespace-nowrap">Entity</th>
                                <th className="px-3 py-2 sm:px-6 sm:py-4 text-left text-[9px] sm:text-[10px] font-black text-gray-400 uppercase tracking-widest whitespace-nowrap">Item</th>
                                <th className="px-3 py-2 sm:px-6 sm:py-4 text-center text-[9px] sm:text-[10px] font-black text-gray-400 uppercase tracking-widest whitespace-nowrap">Qty</th>
                                <th className="px-3 py-2 sm:px-6 sm:py-4 text-right text-[9px] sm:text-[10px] font-black text-gray-400 uppercase tracking-widest whitespace-nowrap">Rate</th>
                                <th className="px-3 py-2 sm:px-6 sm:py-4 text-right text-[9px] sm:text-[10px] font-black text-gray-400 uppercase tracking-widest whitespace-nowrap">Amount</th>
                            </tr>
                        </thead>
                        <tbody className="divide-y divide-gray-50 font-medium">
                            {reportData.map((t) => (
                                <tr key={t._id} className="hover:bg-gray-50/50">
                                    <td className="px-3 py-2 sm:px-6 sm:py-4 whitespace-nowrap text-[11px] sm:text-xs text-gray-900">{formatDateTime(t.createdAt)}</td>
                                    <td className="px-3 py-2 sm:px-6 sm:py-4 whitespace-nowrap text-[11px] sm:text-xs font-bold text-gray-900">{t.party?.companyName || t.party?.name || t.customer?.companyName || t.customer?.name || t.vendor?.companyName || t.vendor?.name || 'Unknown'}</td>
                                    <td className="px-3 py-2 sm:px-6 sm:py-4 whitespace-nowrap text-[11px] sm:text-xs font-bold text-gray-900">{t.item?.name || 'N/A'}</td>
                                    <td className="px-3 py-2 sm:px-6 sm:py-4 whitespace-nowrap text-center text-[11px] sm:text-xs font-black text-purple-600">{t.quantity}</td>
                                    <td className="px-3 py-2 sm:px-6 sm:py-4 whitespace-nowrap text-right text-[11px] sm:text-xs text-gray-900">{formatCurrency(t.rate || 0)}</td>
                                    <td className="px-3 py-2 sm:px-6 sm:py-4 whitespace-nowrap text-right text-[11px] sm:text-xs font-bold text-gray-900">{formatCurrency((t.quantity || 0) * (t.rate || 0))}</td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            );
        } else if (reportType === 'item_history') {
            return (
                <div className="overflow-x-auto">
                    <table className="min-w-full">
                        <thead className="bg-white border-b border-gray-100">
                            <tr>
                                <th className="px-3 py-2 sm:px-6 sm:py-4 text-left text-[9px] sm:text-[10px] font-black text-gray-400 uppercase tracking-widest whitespace-nowrap">Date</th>
                                <th className="px-3 py-2 sm:px-6 sm:py-4 text-left text-[9px] sm:text-[10px] font-black text-gray-400 uppercase tracking-widest whitespace-nowrap">Type</th>
                                <th className="px-3 py-2 sm:px-6 sm:py-4 text-left text-[9px] sm:text-[10px] font-black text-gray-400 uppercase tracking-widest whitespace-nowrap">Party</th>
                                <th className="px-3 py-2 sm:px-6 sm:py-4 text-left text-[9px] sm:text-[10px] font-black text-gray-400 uppercase tracking-widest whitespace-nowrap">Bill / Ref No</th>
                                <th className="px-3 py-2 sm:px-6 sm:py-4 text-center text-[9px] sm:text-[10px] font-black text-gray-400 uppercase tracking-widest whitespace-nowrap">Qty</th>
                                <th className="px-3 py-2 sm:px-6 sm:py-4 text-right text-[9px] sm:text-[10px] font-black text-gray-400 uppercase tracking-widest whitespace-nowrap">Rate</th>
                                <th className="px-3 py-2 sm:px-6 sm:py-4 text-right text-[9px] sm:text-[10px] font-black text-gray-400 uppercase tracking-widest whitespace-nowrap">Amount</th>
                            </tr>
                        </thead>
                        <tbody className="divide-y divide-gray-50 font-medium">
                            {reportData.map((tx, idx) => (
                                <tr key={idx} className="hover:bg-gray-50/50 cursor-pointer" onClick={() => handlePrintRow(tx)}>
                                    <td className="px-3 py-2 sm:px-6 sm:py-4 whitespace-nowrap text-[11px] sm:text-xs text-gray-900">{formatDateTime(tx.date)}</td>
                                    <td className="px-3 py-2 sm:px-6 sm:py-4 whitespace-nowrap text-[11px] sm:text-xs font-bold">
                                        <span className={`px-2 py-0.5 rounded ${tx.type === 'Purchase' ? 'bg-purple-100 text-purple-700' : 'bg-emerald-100 text-emerald-700'}`}>
                                            {tx.type}
                                        </span>
                                    </td>
                                    <td className="px-3 py-2 sm:px-6 sm:py-4 whitespace-nowrap text-[11px] sm:text-xs text-gray-800 font-bold">{tx.partyName}</td>
                                    <td className="px-3 py-2 sm:px-6 sm:py-4 whitespace-nowrap text-[11px] sm:text-xs font-black text-indigo-600">
                                        {tx.billNumber}
                                    </td>
                                    <td className="px-3 py-2 sm:px-6 sm:py-4 whitespace-nowrap text-center text-[11px] sm:text-xs font-black text-gray-900">{tx.quantity}</td>
                                    <td className="px-3 py-2 sm:px-6 sm:py-4 whitespace-nowrap text-right text-[11px] sm:text-xs text-gray-900">{formatCurrency(tx.rate)}</td>
                                    <td className="px-3 py-2 sm:px-6 sm:py-4 whitespace-nowrap text-right text-[11px] sm:text-xs font-bold text-gray-900">{formatCurrency((tx.quantity || 0) * (tx.rate || 0))}</td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            );
        }
    };

    const navButtons = [
        { id: 'stock', label: '📦 Current Stock' },
        { id: 'inward', label: '📥 Inward / Purchases' },
        { id: 'sales', label: '📤 Outward / Sales' },
        { id: 'item_history', label: '🔍 Item History' },
        { id: 'performance', label: '👤 Sales by User' },
        { id: 'daywise_receivables', label: '💸 Daywise Receivables' },
        { id: 'detailed_ledger', label: '📒 Detailed Ledger' },
        { id: 'damaged_goods', label: '❌ Damaged Goods' },
        { id: 'returns', label: '↩️ Stock Returns' },
    ];

    return (
        <div className="space-y-4 pb-24 lg:pb-8">
            <div className="flex justify-between items-center pb-2 border-b border-gray-100 print:hidden">
                <div className="flex items-center space-x-3">
                    <Link to="/reports-hub" className="p-2 bg-gray-50 text-gray-500 hover:text-gray-800 hover:bg-gray-200 rounded-lg transition-colors group">
                        <svg className="w-5 h-5 transform group-hover:-translate-x-1 transition-transform" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M10 19l-7-7m0 0l7-7m-7 7h18" /></svg>
                    </Link>
                    <div className="w-8 h-8 bg-white shadow-sm border border-gray-100 rounded flex items-center justify-center text-lg">📊</div>
                    <div>
                        <h1 className="text-lg font-bold text-gray-800 leading-tight">Intelligence & Analytics</h1>
                        <p className="text-[10px] text-gray-400 font-bold uppercase tracking-widest">Comprehensive Business Reports</p>
                    </div>
                </div>
            </div>

            {/* Report Selection Tabs */}
            <div className="bg-white p-3 rounded-xl shadow-sm border border-gray-200 print:hidden">
                <div className="flex flex-wrap gap-2">
                    {navButtons.map(btn => (
                        <button
                            key={btn.id}
                            onClick={() => { setReportType(btn.id); setReportData([]); }}
                            className={`flex items-center justify-center gap-2 px-4 py-2 text-xs font-bold rounded-lg transition-all flex-grow sm:flex-grow-0 ${reportType === btn.id ? 'bg-primary-50 text-primary-700 shadow-sm ring-1 ring-primary-200' : 'text-gray-500 hover:bg-gray-50 hover:text-gray-700 bg-white border border-gray-100'}`}
                        >
                            {btn.label}
                        </button>
                    ))}
                </div>
            </div>

            {/* Filters & Actions Bar */}
            <div className="bg-white p-4 rounded-xl shadow-sm border border-gray-200 flex flex-col md:flex-row gap-4 justify-between items-center print:hidden">
                
                {/* Left Side: Parameters */}
                <div className="flex flex-wrap items-center gap-3 w-full md:w-auto">
                    <span className="text-[10px] font-black text-gray-400 uppercase tracking-widest bg-gray-50 px-2 py-1 rounded">Parameters</span>
                    
                    {(reportType === 'detailed_ledger' || reportType === 'daywise_receivables') && (
                        <div className="w-[300px]">
                            <SearchableSelect
                                options={parties.map(c => ({ 
                                    value: c._id, 
                                    label: c.companyName ? `${c.name} (${c.companyName})` : c.name 
                                }))}
                                value={selectedParty}
                                onChange={(e) => setSelectedParty(e?.target?.value || e)}
                                placeholder="Search & Select Party / Customer..."
                            />
                        </div>
                    )}

                    {reportType === 'item_history' && (
                        <div className="w-[300px]">
                            <SearchableSelect
                                options={itemsList.map(item => ({ value: item._id, label: item.name + (item.sku ? ` (${item.sku})` : '') }))}
                                value={selectedItem}
                                onChange={(e) => setSelectedItem(e?.target?.value || e)}
                                placeholder="Search & Select Item..."
                            />
                        </div>
                    )}
                    
                    {reportType !== 'stock' && reportType !== 'item_history' && (
                        <div className="flex items-center gap-2 bg-white px-3 py-1.5 rounded-lg border border-gray-200">
                            <input type="date" value={filters.startDate} onChange={(e) => setFilters({ ...filters, startDate: e.target.value })} className="text-xs bg-transparent font-bold text-gray-700 outline-none" />
                            <span className="text-[10px] text-gray-300 font-black uppercase mx-1">TO</span>
                            <input type="date" value={filters.endDate} onChange={(e) => setFilters({ ...filters, endDate: e.target.value })} className="text-xs bg-transparent font-bold text-gray-700 outline-none" />
                        </div>
                    )}
                </div>

                {/* Right Side: Actions */}
                <div className="flex items-center gap-2 w-full md:w-auto justify-end">
                    <button onClick={handleGenerateReport} disabled={loading} className="whitespace-nowrap bg-gray-900 text-white px-5 py-2.5 rounded-lg text-xs font-black uppercase tracking-wider hover:bg-black transition-all disabled:opacity-50 shadow-sm">
                        {loading ? 'Processing...' : 'Generate Analysis'}
                    </button>
                    
                    <button onClick={handleExport} disabled={reportData.length === 0} className="whitespace-nowrap bg-emerald-50 text-emerald-600 border border-emerald-200 px-4 py-2.5 rounded-lg text-xs font-black uppercase tracking-wider hover:bg-emerald-100 transition-all disabled:opacity-50 disabled:bg-gray-50 disabled:text-gray-400 disabled:border-gray-200 shadow-sm">
                        Export CSV
                    </button>
                    
                    <button onClick={handlePrintReport} disabled={reportData.length === 0} className="whitespace-nowrap bg-blue-50 text-blue-600 border border-blue-200 px-4 py-2.5 rounded-lg text-xs font-black uppercase tracking-wider hover:bg-blue-100 transition-all disabled:opacity-50 disabled:bg-gray-50 disabled:text-gray-400 disabled:border-gray-200 shadow-sm flex items-center gap-2">
                        <span>🖨️</span> Print
                    </button>
                    
                    {(reportType === 'daywise_receivables' || reportType === 'detailed_ledger') && (
                        <button onClick={handlePrintTally} disabled={reportData.length === 0} className="whitespace-nowrap bg-indigo-50 text-indigo-600 border border-indigo-200 px-4 py-2.5 rounded-lg text-xs font-black uppercase tracking-wider hover:bg-indigo-100 transition-all disabled:opacity-50 shadow-sm flex items-center gap-2">
                            <span>🖨️</span> Print Tally Format
                        </button>
                    )}
                </div>
            </div>

            {/* Results Area */}
            <div className="print-container bg-white print:m-0 print:p-0 print:w-full">
                <div className="hidden print:block text-center mb-6 pb-4 border-b-2 border-gray-800">
                    <h1 className="text-2xl font-black uppercase tracking-wider">{billingSettings?.companyName || 'Reports'}</h1>
                    <p className="text-sm font-bold text-gray-600 uppercase mt-1">
                        {navButtons.find(b => b.id === reportType)?.label?.replace(/[^a-zA-Z\s/]/g, '').trim()} Data
                    </p>
                </div>
                {reportData.length > 0 ? (
                    <div className="bg-white rounded-lg shadow-sm border border-gray-200 print:border-none print:shadow-none overflow-hidden print:overflow-visible">
                        <div className="px-4 py-3 bg-gray-50 border-b border-gray-200 flex justify-between items-center print:bg-white print:p-0 print:mb-4">
                            <h2 className="text-xs font-black text-gray-700 uppercase tracking-wider">
                                {navButtons.find(b => b.id === reportType)?.label} Data
                            </h2>
                            <span className="text-[10px] font-bold bg-white px-2 py-1 rounded text-gray-500 border border-gray-200 print:hidden">
                                {reportData.length} records found
                            </span>
                        </div>
                        <div className="overflow-x-auto w-full print:overflow-visible">
                            {renderTable()}
                        </div>
                    </div>
                ) : (
                    <div className="bg-white rounded-lg border border-dashed border-gray-300 flex flex-col items-center justify-center p-12 text-center h-[50vh] print:hidden">
                        <div className="text-4xl mb-4 grayscale opacity-20">📊</div>
                        <h3 className="text-sm font-black text-gray-600 uppercase tracking-widest">No Intelligence Generated</h3>
                        <p className="text-xs text-gray-400 max-w-xs mt-2">Select your report type and click generate to view data.</p>
                    </div>
                )}
            </div>

            {selectedUser && (
                <Drawer 
                    isOpen={true} 
                    onClose={() => setSelectedUser(null)}
                    title={`Documents Generated by ${selectedUser.name}`}
                    description={`Invoices: ${selectedUser.invoiceCount} (${formatCurrency(selectedUser.invoiceAmount)}) | Quotations: ${selectedUser.quotationCount} (${formatCurrency(selectedUser.quotationAmount)})`}
                    size="xl"
                >
                    <div className="overflow-x-auto w-full">
                        <table className="min-w-full">
                            <thead className="bg-gray-50 border-b border-gray-100">
                                <tr>
                                    <th className="px-3 py-2 sm:px-4 sm:py-3 text-left text-[9px] sm:text-[10px] font-black text-gray-400 uppercase tracking-widest whitespace-nowrap">Date</th>
                                    <th className="px-3 py-2 sm:px-4 sm:py-3 text-left text-[9px] sm:text-[10px] font-black text-gray-400 uppercase tracking-widest whitespace-nowrap">Document #</th>
                                    <th className="px-3 py-2 sm:px-4 sm:py-3 text-left text-[9px] sm:text-[10px] font-black text-gray-400 uppercase tracking-widest whitespace-nowrap">Customer</th>
                                    <th className="px-3 py-2 sm:px-4 sm:py-3 text-left text-[9px] sm:text-[10px] font-black text-gray-400 uppercase tracking-widest whitespace-nowrap">Type / Status</th>
                                    <th className="px-3 py-2 sm:px-4 sm:py-3 text-right text-[9px] sm:text-[10px] font-black text-gray-400 uppercase tracking-widest whitespace-nowrap">Amount</th>
                                </tr>
                            </thead>
                            <tbody className="divide-y divide-gray-50">
                                {selectedUser.orders?.map(order => (
                                    <tr key={order._id} className="hover:bg-gray-50/50">
                                        <td className="px-3 py-2 sm:px-4 sm:py-3 whitespace-nowrap text-[11px] sm:text-xs text-gray-600 font-medium">{new Date(order.orderDate).toLocaleDateString()}</td>
                                        <td className="px-3 py-2 sm:px-4 sm:py-3 whitespace-nowrap text-[11px] sm:text-xs font-bold text-indigo-600">{order.orderNumber}</td>
                                        <td className="px-3 py-2 sm:px-4 sm:py-3 whitespace-nowrap text-[11px] sm:text-xs font-bold text-gray-800">{order.party?.companyName || order.party?.name || order.customer?.companyName || order.customer?.name || 'Unknown'}</td>
                                        <td className="px-3 py-2 sm:px-4 sm:py-3 whitespace-nowrap text-[9px] sm:text-[10px] font-bold uppercase tracking-wider text-gray-500">
                                            {(order.isEstimation || order.orderNumber?.startsWith('E-')) ? (
                                                <span className="bg-orange-100 text-orange-700 px-1.5 py-0.5 sm:px-2 sm:py-0.5 rounded mr-2">QUOTATION</span>
                                            ) : (
                                                <span className="bg-emerald-100 text-emerald-700 px-1.5 py-0.5 sm:px-2 sm:py-0.5 rounded mr-2">INVOICE</span>
                                            )}
                                            {order.status}
                                        </td>
                                        <td className="px-3 py-2 sm:px-4 sm:py-3 whitespace-nowrap text-[11px] sm:text-xs font-black text-gray-900 text-right">{formatCurrency(order.totalAmount)}</td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                </Drawer>
            )}
        </div>
    );
};

export default Reports;
