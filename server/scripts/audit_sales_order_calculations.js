/**
 * Sales Order Calculation Audit Script
 * =====================================
 * Purpose: Identify all sales orders where the stored totals do not match
 *          what the calculation engine should produce.
 *
 * Run from project root:
 *   cd server && node scripts/audit_sales_order_calculations.js
 *
 * Output: Console report + writes audit_report.json in the same directory.
 */

import dotenv from 'dotenv';
import mongoose from 'mongoose';
import { fileURLToPath } from 'url';
import path from 'path';
import fs from 'fs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.join(__dirname, '..', '.env') });

// ── Connect to DB ──────────────────────────────────────────────────────────────
const MONGO_URI = process.env.MONGO_URI || process.env.MONGODB_URI;
if (!MONGO_URI) {
    console.error('❌  MONGO_URI not found in .env');
    process.exit(1);
}

const appConn = mongoose.createConnection(MONGO_URI, {
    serverSelectionTimeoutMS: 15000,
});

appConn.once('open', () => console.log('✅  MongoDB connected'));
appConn.on('error', err => { console.error('MongoDB error:', err.message); process.exit(1); });

// ── Minimal SalesOrder schema (no hooks — read-only) ──────────────────────────
const salesOrderSchema = new mongoose.Schema({}, { strict: false });
const SalesOrder = appConn.model('SalesOrder', salesOrderSchema, 'salesorders');

// ── Calculation logic (mirrors server/models/SalesOrder.js pre-validate hook) ─
function computeLineTotal(item) {
    const billingUnit = (item.billingUnit || 'pieces').toLowerCase();
    let lineTotal = 0;
    switch (billingUnit) {
        case 'sqft':
            lineTotal = (item.totalSqFt || 0) * (item.price || 0);
            break;
        case 'boxes':
            lineTotal = (item.boxCount || 0) * (item.price || 0);
            break;
        default:
            lineTotal = (item.quantity || 0) * (item.price || 0);
    }
    return Math.round(lineTotal * 100) / 100;
}

function computeOrderTotals(order) {
    const items = order.items || [];
    const recomputedItems = items.map(item => ({
        ...item,
        computedTotal: computeLineTotal(item),
        storedTotal: Math.round((item.total || 0) * 100) / 100,
    }));

    const computedItemsTotal = Math.round(
        recomputedItems.reduce((s, i) => s + i.computedTotal, 0) * 100
    ) / 100;

    const computedOrderTotal = Math.round((
        computedItemsTotal +
        (Number(order.loadingCharges) || 0) +
        (Number(order.unloadingCharges) || 0) +
        (Number(order.transportCharges) || 0) +
        (Number(order.taxAmount) || 0) +
        (Number(order.roundOffAmount) || 0) +
        (Number(order.oldBalance) || 0) -
        (Number(order.discountAmount) || 0) -
        (Number(order.advanceAmount) || 0)
    ) * 100) / 100;

    return { recomputedItems, computedItemsTotal, computedOrderTotal };
}

// ── Main audit ─────────────────────────────────────────────────────────────────
async function runAudit() {
    await new Promise(resolve => appConn.once('open', resolve).once('error', resolve));

    console.log('\n🔍  Fetching all sales orders...');
    const orders = await SalesOrder.find({}).lean();
    console.log(`    Found ${orders.length} orders total.\n`);

    const TOLERANCE = 0.02; // ₹0.02 tolerance for floating-point noise
    const affected = [];
    const warnings = [];
    let totalDiscrepancy = 0;

    for (const order of orders) {
        const { recomputedItems, computedItemsTotal, computedOrderTotal } = computeOrderTotals(order);

        const storedTotal = Math.round((order.totalAmount || 0) * 100) / 100;
        const storedItemsTotal = Math.round((order.itemsTotal || 0) * 100) / 100;

        // Check line-item discrepancies
        const itemIssues = [];
        for (const ri of recomputedItems) {
            if (Math.abs(ri.computedTotal - ri.storedTotal) > TOLERANCE) {
                itemIssues.push({
                    name: ri.name || String(ri.item),
                    billingUnit: ri.billingUnit || 'pieces',
                    quantity: ri.quantity,
                    boxCount: ri.boxCount,
                    totalSqFt: ri.totalSqFt,
                    price: ri.price,
                    storedTotal: ri.storedTotal,
                    computedTotal: ri.computedTotal,
                    diff: Math.round((ri.computedTotal - ri.storedTotal) * 100) / 100,
                });
            }

            // Warn: billingUnit mismatch hints
            if (ri.billingUnit === 'sqft' && (ri.totalSqFt || 0) === 0 && (ri.quantity || 0) > 0) {
                warnings.push({
                    orderNumber: order.orderNumber,
                    item: ri.name || String(ri.item),
                    issue: 'billingUnit=sqft but totalSqFt=0 (may have billed ₹0 for this item)',
                });
            }
            if (ri.billingUnit === 'boxes' && (ri.boxCount || 0) === 0 && (ri.quantity || 0) > 0) {
                warnings.push({
                    orderNumber: order.orderNumber,
                    item: ri.name || String(ri.item),
                    issue: 'billingUnit=boxes but boxCount=0 (may have billed ₹0 for this item)',
                });
            }
        }

        const orderTotalDiff = Math.round((computedOrderTotal - storedTotal) * 100) / 100;

        if (Math.abs(orderTotalDiff) > TOLERANCE || itemIssues.length > 0) {
            affected.push({
                orderNumber: order.orderNumber,
                tenantId: order.tenantId,
                status: order.status,
                isEstimation: order.isEstimation,
                orderDate: order.orderDate,
                storedTotal,
                computedTotal: computedOrderTotal,
                totalDiff: orderTotalDiff,
                storedItemsTotal,
                computedItemsTotal,
                itemIssues,
            });
            totalDiscrepancy += Math.abs(orderTotalDiff);
        }
    }

    // ── Print Summary ──────────────────────────────────────────────────────────
    console.log('═══════════════════════════════════════════════════════════════');
    console.log('               SALES ORDER CALCULATION AUDIT REPORT           ');
    console.log('═══════════════════════════════════════════════════════════════');
    console.log(`Total orders scanned  : ${orders.length}`);
    console.log(`Orders with issues    : ${affected.length}`);
    console.log(`Total ₹ discrepancy   : ₹${totalDiscrepancy.toFixed(2)}`);
    console.log(`Warnings (zero-billed): ${warnings.length}`);
    console.log('───────────────────────────────────────────────────────────────');

    if (affected.length === 0) {
        console.log('\n✅  All orders have matching calculations. No issues found!\n');
    } else {
        console.log('\n⚠️  AFFECTED ORDERS:\n');
        for (const o of affected) {
            const sign = o.totalDiff > 0 ? '+' : '';
            console.log(`  ${o.orderNumber}  |  Stored: ₹${o.storedTotal}  |  Correct: ₹${o.computedTotal}  |  Diff: ${sign}₹${o.totalDiff}  |  Status: ${o.status}`);
            for (const ii of o.itemIssues) {
                console.log(`    └─ [${ii.billingUnit}] ${ii.name}: stored ₹${ii.storedTotal} vs computed ₹${ii.computedTotal} (diff ${ii.diff > 0 ? '+' : ''}₹${ii.diff})`);
            }
        }
        console.log('');
    }

    if (warnings.length > 0) {
        console.log('⚠️  ZERO-BILLING WARNINGS (items billed ₹0 due to missing fields):');
        for (const w of warnings) {
            console.log(`  ${w.orderNumber}: ${w.item} → ${w.issue}`);
        }
        console.log('');
    }

    // ── Write JSON report ──────────────────────────────────────────────────────
    const reportPath = path.join(__dirname, 'audit_report.json');
    fs.writeFileSync(reportPath, JSON.stringify({
        generatedAt: new Date().toISOString(),
        summary: {
            totalOrders: orders.length,
            affectedOrders: affected.length,
            totalDiscrepancyRupees: Math.round(totalDiscrepancy * 100) / 100,
            warnings: warnings.length,
        },
        affectedOrders: affected,
        zeroBillingWarnings: warnings,
    }, null, 2));
    console.log(`📄  Full report written to: ${reportPath}`);
    console.log('═══════════════════════════════════════════════════════════════\n');

    await appConn.close();
    process.exit(0);
}

runAudit().catch(err => {
    console.error('Audit failed:', err);
    process.exit(1);
});
