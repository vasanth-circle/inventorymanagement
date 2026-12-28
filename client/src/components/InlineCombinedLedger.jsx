import { useState, useEffect, useCallback } from 'react';
import api from '../utils/api';
import { toast } from 'react-hot-toast';
import { exportToCSV } from '../utils/helpers';

const fmt = (n) => Number(n || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/**
 * Draft inline Combined Ledger view for VendorLedger & CustomerLedger.
 * Renders Sales + Purchase merged statement for a linked vendor/customer pair
 * without altering the underlying separate VendorLedger / CustomerLedger DB data.
 */
const InlineCombinedLedger = ({ vendorId, from = '', to = '' }) => {
    const [data, setData] = useState(null);
    const [loading, setLoading] = useState(false);
    const [entryFilter, setEntryFilter] = useState('all'); // 'all' | 'sales' | 'purchase' | 'payment'

    const fetchCombined = useCallback(async () => {
        if (!vendorId) { setData(null); return; }
        try {
            setLoading(true);
            const params = {};
            if (from) params.from = from;
            if (to) params.to = to;
            const res = await api.get(`/vendor-ledger/${vendorId}/combined`, { params });
            setData(res.data?.data || null);
        } catch (err) {
            toast.error(err.response?.data?.message || 'Failed to fetch combined ledger');
            setData(null);
        } finally {
            setLoading(false);
        }
    }, [vendorId, from, to]);

    useEffect(() => {
        fetchCombined();
    }, [fetchCombined]);

    const getTypeLabel = (source, type) => {
        if (source === 'purchase') {
            if (type === 'bill') return 'Purchase Bill';
            if (type === 'payment') return 'Paid to Vendor';
            return 'Purchase Adj';
        }
        if (type === 'bill') return 'Sales Bill';
        if (type === 'payment') return 'Payment Rcvd';
        return 'Sales Adj';
    };

    const entryStyle = (source, type) => {
        if (source === 'purchase') {
            if (type === 'bill') return { bg: 'bg-orange-50', badge: 'bg-orange-100 text-orange-800', label: '📦 Purchase Bill' };
            if (type === 'payment') return { bg: 'bg-orange-100', badge: 'bg-orange-200 text-orange-900', label: '💸 Paid to Vendor' };
            return { bg: 'bg-orange-50', badge: 'bg-orange-100 text-orange-700', label: '⚙️ Purchase Adj' };
        }
        if (type === 'bill') return { bg: 'bg-emerald-50', badge: 'bg-emerald-100 text-emerald-800', label: '🧾 Sales Bill' };
        if (type === 'payment') return { bg: 'bg-emerald-100', badge: 'bg-emerald-200 text-emerald-900', label: '✅ Payment Rcvd' };
        return { bg: 'bg-emerald-50', badge: 'bg-emerald-100 text-emerald-700', label: '⚙️ Sales Adj' };
    };

    if (loading && !data) {
        return (
            <div className="bg-white rounded-xl shadow-sm border border-gray-100 p-12 flex justify-center items-center">
                <div className="animate-spin rounded-full h-10 w-10 border-b-2 border-purple-600"></div>
            </div>
        );
    }

    if (!data) return null;

    const {
        vendor,
        customer,
        combinedLedger = [],
        bbf = 0,
        netBalance = 0,
        salesDebitTotal = 0,
        salesCreditTotal = 0,
        purchaseCreditTotal = 0,
        purchaseDebitTotal = 0,
    } = data;

    const vendorOpening = !from ? (vendor?.openingBalance || 0) : 0;
    const customerOpening = !from ? (customer?.openingBalance || 0) : 0;

    const filteredLedger = combinedLedger.filter(entry => {
        if (entryFilter === 'sales') return entry.source === 'sales' && entry.type !== 'payment';
        if (entryFilter === 'purchase') return entry.source === 'purchase' && entry.type !== 'payment';
        if (entryFilter === 'payment') return entry.type === 'payment';
        return true;
    });

    const showBbfRow = entryFilter === 'all' && bbf !== 0;
    const totalDebitInclBbf = (showBbfRow && bbf > 0 ? bbf : 0) + filteredLedger.reduce((s, e) => s + (e.combinedDebit || 0), 0);
    const totalCreditInclBbf = (showBbfRow && bbf < 0 ? Math.abs(bbf) : 0) + filteredLedger.reduce((s, e) => s + (e.combinedCredit || 0), 0);
    const displayClosingBalance = entryFilter === 'all' ? netBalance : (totalDebitInclBbf - totalCreditInclBbf);

    const filterLabelMap = {
        all: 'Total Ledger',
        sales: 'Sales Only',
        purchase: 'Purchase Only',
        payment: 'Payments Only',
    };

    const handleExportCSV = () => {
        const partyName = (vendor?.companyName || vendor?.name || 'Party').replace(/[^a-zA-Z0-9_-]/g, '_');
        const rows = [];
        if (showBbfRow) {
            rows.push({
                '#': '—',
                Date: from ? new Date(from).toLocaleDateString('en-IN') : 'Opening',
                'Ref No.': 'B/F',
                Particulars: 'Balance Brought Forward',
                Type: 'B/F',
                'Payment Mode': '',
                'Debit (Dr)': bbf > 0 ? bbf : 0,
                'Credit (Cr)': bbf < 0 ? Math.abs(bbf) : 0,
                'Net Balance': `${Math.abs(bbf)} ${bbf >= 0 ? 'Dr' : 'Cr'}`,
            });
        }
        filteredLedger.forEach((e, i) => {
            rows.push({
                '#': i + 1,
                Date: new Date(e.date).toLocaleDateString('en-IN'),
                'Ref No.': e.refNumber || '-',
                Particulars: e.description || (e.source === 'purchase' ? 'Purchase transaction' : 'Sales transaction'),
                Type: getTypeLabel(e.source, e.type),
                'Payment Mode': e.paymentMode || '',
                'Debit (Dr)': e.combinedDebit || 0,
                'Credit (Cr)': e.combinedCredit || 0,
                'Net Balance': `${Math.abs(e.balance)} ${e.balance >= 0 ? 'Dr' : 'Cr'}`,
            });
        });
        exportToCSV(rows, `Combined_Ledger_${partyName}_${entryFilter}`);
    };

    return (
        <div className="space-y-4">
            {/* Summary Cards */}
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
                <div className={`col-span-2 rounded-2xl p-5 shadow border-2 ${netBalance > 0 ? 'bg-emerald-50 border-emerald-400' : netBalance < 0 ? 'bg-red-50 border-red-400' : 'bg-gray-50 border-gray-300'}`}>
                    <p className="text-xs font-bold uppercase tracking-wider text-gray-500">NET Balance (Combined Sales + Purchase)</p>
                    <p className={`text-3xl font-black mt-1 ${netBalance > 0 ? 'text-emerald-600' : netBalance < 0 ? 'text-red-600' : 'text-gray-500'}`}>
                        ₹{fmt(Math.abs(netBalance))}
                    </p>
                    <p className={`text-sm mt-1 font-bold ${netBalance > 0 ? 'text-emerald-700' : netBalance < 0 ? 'text-red-700' : 'text-gray-500'}`}>
                        {netBalance > 0 ? '✅ Party owes YOU — Net Receivable (Dr)' : netBalance < 0 ? '⚠️ You owe PARTY — Net Payable (Cr)' : '✔ Fully Settled'}
                    </p>
                    {bbf !== 0 && (
                        <p className="text-xs mt-1.5 text-gray-600 font-medium">
                            {from ? 'B/F' : 'Opening Bal'}: ₹{fmt(Math.abs(bbf))} {bbf >= 0 ? 'Dr' : 'Cr'} &nbsp;|&nbsp; Period Net: ₹{fmt(Math.abs(netBalance - bbf))} {(netBalance - bbf) >= 0 ? 'Dr' : 'Cr'}
                        </p>
                    )}
                </div>
                <div className="bg-emerald-50 border border-emerald-200 rounded-xl p-4 shadow-sm">
                    <p className="text-xs font-semibold text-gray-500 uppercase tracking-wider">Sales (Billed)</p>
                    <p className="text-2xl font-black mt-1 text-emerald-600">₹{fmt(salesDebitTotal)}</p>
                    <p className="text-xs mt-1 text-emerald-700">Received: ₹{fmt(salesCreditTotal)}</p>
                    {customerOpening !== 0 && (
                        <p className="text-[11px] mt-0.5 text-gray-600 font-medium">
                            Opening: ₹{fmt(customerOpening)} (Total: ₹{fmt(salesDebitTotal + customerOpening)})
                        </p>
                    )}
                </div>
                <div className="bg-orange-50 border border-orange-200 rounded-xl p-4 shadow-sm">
                    <p className="text-xs font-semibold text-gray-500 uppercase tracking-wider">Purchase (Billed)</p>
                    <p className="text-2xl font-black mt-1 text-orange-600">₹{fmt(purchaseCreditTotal)}</p>
                    <p className="text-xs mt-1 text-orange-700">Paid: ₹{fmt(purchaseDebitTotal)}</p>
                    {vendorOpening !== 0 && (
                        <p className="text-[11px] mt-0.5 text-gray-600 font-medium">
                            Opening: ₹{fmt(vendorOpening)} (Total: ₹{fmt(purchaseCreditTotal + vendorOpening)})
                        </p>
                    )}
                </div>
            </div>

            {/* Separation Filter + CSV */}
            <div className="flex flex-wrap items-center justify-between gap-3 bg-white p-3 rounded-xl border border-gray-100 shadow-sm">
                <div className="flex flex-wrap items-center gap-1.5 bg-gray-100 p-1 rounded-xl">
                    {[
                        { key: 'all', label: '📒 Total Ledger' },
                        { key: 'sales', label: '🧾 Sales Only' },
                        { key: 'purchase', label: '📦 Purchase Only' },
                        { key: 'payment', label: '💸 Payments Only' },
                    ].map(tab => (
                        <button
                            key={tab.key}
                            type="button"
                            onClick={() => setEntryFilter(tab.key)}
                            className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-all ${
                                entryFilter === tab.key
                                    ? 'bg-purple-600 text-white shadow-sm'
                                    : 'text-gray-600 hover:bg-white hover:text-gray-900'
                            }`}
                        >
                            {tab.label}
                        </button>
                    ))}
                </div>
                <button
                    type="button"
                    onClick={handleExportCSV}
                    className="px-3 py-1.5 bg-emerald-600 text-white rounded-lg hover:bg-emerald-700 font-semibold text-xs shadow"
                >
                    📥 Export CSV
                </button>
            </div>

            {/* Table */}
            <div className="bg-white rounded-xl shadow-sm border border-gray-100 overflow-hidden">
                <div className="px-5 py-3 border-b border-gray-100 flex items-center justify-between bg-gradient-to-r from-purple-50 to-indigo-50">
                    <h2 className="font-bold text-gray-800">
                        Combined Transaction Statement
                        {entryFilter !== 'all' && (
                            <span className="ml-2 text-xs font-semibold text-purple-700 bg-purple-100 px-2 py-0.5 rounded-full">
                                {filterLabelMap[entryFilter]}
                            </span>
                        )}
                    </h2>
                    <span className="text-sm text-gray-500">
                        {entryFilter === 'all' ? `${combinedLedger.length} entries` : `${filteredLedger.length} of ${combinedLedger.length} entries`}
                    </span>
                </div>
                {filteredLedger.length === 0 && !showBbfRow ? (
                    <div className="text-center py-12 text-gray-400">
                        <p className="text-3xl mb-2">📒</p>
                        <p className="text-sm font-medium">No entries match "{filterLabelMap[entryFilter]}".</p>
                    </div>
                ) : (
                    <div className="overflow-x-auto">
                        <table className="w-full text-left">
                            <thead>
                                <tr className="bg-gray-50 border-b border-gray-100">
                                    <th className="px-4 py-3 text-xs font-semibold text-gray-500 uppercase">#</th>
                                    <th className="px-4 py-3 text-xs font-semibold text-gray-500 uppercase">Date</th>
                                    <th className="px-4 py-3 text-xs font-semibold text-gray-500 uppercase">Ref No.</th>
                                    <th className="px-4 py-3 text-xs font-semibold text-gray-500 uppercase">Particulars</th>
                                    <th className="px-4 py-3 text-xs font-semibold text-gray-500 uppercase">Type</th>
                                    <th className="px-4 py-3 text-xs font-semibold text-gray-500 uppercase text-right">Debit (Dr)</th>
                                    <th className="px-4 py-3 text-xs font-semibold text-gray-500 uppercase text-right">Credit (Cr)</th>
                                    <th className="px-4 py-3 text-xs font-semibold text-gray-500 uppercase text-right">Net Balance</th>
                                </tr>
                            </thead>
                            <tbody className="divide-y divide-gray-50">
                                {showBbfRow && (
                                    <tr className="bg-blue-50">
                                        <td className="px-4 py-2 text-gray-400 text-xs">—</td>
                                        <td className="px-4 py-2 text-xs text-gray-500 font-semibold" colSpan={3}>Balance Brought Forward</td>
                                        <td className="px-4 py-2"><span className="inline-block text-xs font-semibold px-2 py-0.5 rounded-full bg-blue-100 text-blue-700">B/F</span></td>
                                        <td className="px-4 py-2 text-right text-xs font-bold text-gray-700">{bbf > 0 ? fmt(bbf) : '—'}</td>
                                        <td className="px-4 py-2 text-right text-xs font-bold text-gray-700">{bbf < 0 ? fmt(Math.abs(bbf)) : '—'}</td>
                                        <td className="px-4 py-2 text-right">
                                            <span className={`text-sm font-black ${bbf >= 0 ? 'text-emerald-600' : 'text-red-600'}`}>
                                                ₹{fmt(Math.abs(bbf))} <span className="text-xs font-bold">{bbf >= 0 ? 'Dr' : 'Cr'}</span>
                                            </span>
                                        </td>
                                    </tr>
                                )}
                                {filteredLedger.map((entry, i) => {
                                    const st = entryStyle(entry.source, entry.type);
                                    return (
                                        <tr key={`${entry._id}-${i}`} className={`${st.bg} hover:brightness-95 transition-all`}>
                                            <td className="px-4 py-3 text-gray-400 text-sm">{i + 1}</td>
                                            <td className="px-4 py-3 text-sm text-gray-700 whitespace-nowrap">
                                                {new Date(entry.date).toLocaleDateString('en-IN')}
                                            </td>
                                            <td className="px-4 py-3 text-sm font-mono font-semibold text-gray-800">{entry.refNumber || '-'}</td>
                                            <td className="px-4 py-3 text-sm text-gray-600 max-w-xs">
                                                {entry.description || (entry.source === 'purchase' ? 'Purchase transaction' : 'Sales transaction')}
                                                {entry.notes && <div className="text-xs text-gray-400 mt-0.5">{entry.notes}</div>}
                                            </td>
                                            <td className="px-4 py-3">
                                                <span className={`inline-block text-xs font-semibold px-2 py-0.5 rounded-full ${st.badge}`}>{st.label}</span>
                                                {entry.paymentMode && entry.paymentMode !== 'cash' && (
                                                    <span className="ml-1 inline-block text-[10px] font-bold text-gray-400 uppercase">{entry.paymentMode}</span>
                                                )}
                                            </td>
                                            <td className="px-4 py-3 text-right font-semibold">
                                                {entry.combinedDebit > 0
                                                    ? <span className="text-emerald-700">₹{fmt(entry.combinedDebit)}</span>
                                                    : <span className="text-gray-300">—</span>}
                                            </td>
                                            <td className="px-4 py-3 text-right font-semibold">
                                                {entry.combinedCredit > 0
                                                    ? <span className="text-red-600">₹{fmt(entry.combinedCredit)}</span>
                                                    : <span className="text-gray-300">—</span>}
                                            </td>
                                            <td className="px-4 py-3 text-right">
                                                <span className={`text-sm font-black ${entry.balance > 0 ? 'text-emerald-600' : entry.balance < 0 ? 'text-red-600' : 'text-gray-500'}`}>
                                                    ₹{fmt(Math.abs(entry.balance))}
                                                </span>
                                                <span className={`text-[10px] font-bold ml-1 ${entry.balance > 0 ? 'text-emerald-500' : entry.balance < 0 ? 'text-red-500' : 'text-gray-400'}`}>
                                                    {entry.balance > 0 ? 'Dr' : entry.balance < 0 ? 'Cr' : ''}
                                                </span>
                                            </td>
                                        </tr>
                                    );
                                })}
                            </tbody>
                            <tfoot>
                                <tr className="bg-gray-100 border-t-2 border-gray-300">
                                    <td colSpan={5} className="px-4 py-3 font-bold text-gray-700 text-sm">
                                        {entryFilter === 'all'
                                            ? `Totals (incl. ${from ? 'B/F' : 'Opening'}) & Net Closing Balance`
                                            : `Filtered Totals (${filterLabelMap[entryFilter]})`}
                                    </td>
                                    <td className="px-4 py-3 text-right font-black text-sm text-emerald-700">
                                        ₹{fmt(totalDebitInclBbf)}
                                    </td>
                                    <td className="px-4 py-3 text-right font-black text-sm text-red-600">
                                        ₹{fmt(totalCreditInclBbf)}
                                    </td>
                                    <td className="px-4 py-3 text-right">
                                        <span className={`text-base font-black ${displayClosingBalance > 0 ? 'text-emerald-600' : displayClosingBalance < 0 ? 'text-red-600' : 'text-gray-500'}`}>
                                            ₹{fmt(Math.abs(displayClosingBalance))}
                                            <span className="text-xs ml-1">{displayClosingBalance > 0 ? 'Dr' : displayClosingBalance < 0 ? 'Cr' : ''}</span>
                                        </span>
                                    </td>
                                </tr>
                            </tfoot>
                        </table>
                    </div>
                )}
            </div>
        </div>
    );
};

export default InlineCombinedLedger;
