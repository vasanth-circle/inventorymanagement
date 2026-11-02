import { useState, useEffect, useContext } from 'react';
import { InventoryContext } from '../context/InventoryContext';
import { formatCurrency, formatDate, getStockStatusColor, exportToCSV, debounce } from '../utils/helpers';
import toast from 'react-hot-toast';
import SearchableSelect from '../components/SearchableSelect';
import Drawer from '../components/ui/Drawer';
import FormField, { FormSection } from '../components/ui/FormField';
import EmptyState from '../components/ui/EmptyState';

const Inventory = () => {
    const {
        items, fetchItems, deleteItem, createItem, updateItem,
        categories, locations, fetchLocations, loading, confirmDelete,
        billingSettings, activePreset, hsnCodes, fetchHsnCodes, sizes, brands, finishes,
        currencySymbol = '₹'
    } = useContext(InventoryContext);
    const [filters, setFilters] = useState({
        search: '',
        category: '',
        status: '',
        location: '',
        page: 1,
        limit: 10,
    });

    const [pagination, setPagination] = useState({ totalPages: 1, currentPage: 1, totalItems: 0 });
    const [editingItem, setEditingItem] = useState(null);
    const [editFormData, setEditFormData] = useState({
        name: '',
        barcode: '',
        category: '',
        price: '',
        purchasePrice: '',
        minStockThreshold: '',
        location: '',
        description: '',
        brand: '',
        partNumber: '',
        size: '',
        hsn: '',
        pcsPerBox: '',
        sqFtPerPc: '',
        unitType: 'box',
    });
    const [editCustomFields, setEditCustomFields] = useState([]);
    const [editLoading, setEditLoading] = useState(false);

    const [isCreateModalOpen, setIsCreateModalOpen] = useState(false);
    const [createFormData, setCreateFormData] = useState({
        name: '',
        barcode: '',
        category: '',
        price: '',
        purchasePrice: '',
        minStockThreshold: '',
        location: '',
        description: '',
        brand: '',
        partNumber: '',
        size: '',
        hsn: '',
        pcsPerBox: '',
        sqFtPerPc: '',
        unitType: 'box',
    });
    const [createCustomFields, setCreateCustomFields] = useState([]);
    const [createLoading, setCreateLoading] = useState(false);

    // Auto-calculate SqFt from Size text ONLY when no managed size selected
    // (Only applies to small numbers that are likely in feet, e.g. '2x4' = 8 sqft)
    // For mm/cm sizes like '2400X800', user should use managed sizes list or enter sqFtPerPc manually

    const handleSearch = debounce((value) => {
        setFilters(prev => ({ ...prev, search: value, page: 1 }));
    }, 500);

    const handleExport = () => {
        exportToCSV(items, 'inventory-export.csv');
    };

    const handlePageChange = (newPage) => {
        setFilters(prev => ({ ...prev, page: newPage }));
    };

    const handleAddCustomField = (isEdit = true, defaultKey = '') => {
        const newField = { id: Math.random().toString(36).substring(2, 9), key: defaultKey, value: '' };
        if (isEdit) {
            setEditCustomFields(prev => [...prev, newField]);
        } else {
            setCreateCustomFields(prev => [...prev, newField]);
        }
    };

    const handleUpdateCustomField = (isEdit = true, id, prop, val) => {
        if (isEdit) {
            setEditCustomFields(prev => prev.map(f => f.id === id ? { ...f, [prop]: val } : f));
        } else {
            setCreateCustomFields(prev => prev.map(f => f.id === id ? { ...f, [prop]: val } : f));
        }
    };

    const handleRemoveCustomField = (isEdit = true, id) => {
        if (isEdit) {
            setEditCustomFields(prev => prev.filter(f => f.id !== id));
        } else {
            setCreateCustomFields(prev => prev.filter(f => f.id !== id));
        }
    };

    const handleEdit = (item) => {
        setEditingItem(item);
        const dynamicValues = {};
        if (activePreset?.productFields) {
            activePreset.productFields.forEach(f => {
                dynamicValues[f.name] = item[f.name] !== undefined ? item[f.name] : (item.customFields && item.customFields[f.name] !== undefined ? item.customFields[f.name] : '');
            });
        }

        // Extract custom fields that are NOT part of preset productFields or standard schema fields
        let rawCustomFields = {};
        if (item.customFields) {
            if (item.customFields instanceof Map) {
                rawCustomFields = Object.fromEntries(item.customFields);
            } else if (typeof item.customFields === 'object') {
                rawCustomFields = { ...item.customFields };
            }
        }

        const presetKeys = new Set((activePreset?.productFields || []).map(f => f.name));
        const standardKeys = new Set([
            'name', 'barcode', 'partNumber', 'hsn', 'sku', 'category', 'quantity', 'damagedQuantity',
            'minStockThreshold', 'price', 'purchasePrice', 'purchasePriceSqFt', 'location', 'image',
            'description', 'brand', 'size', 'pcsPerBox', 'sqFtPerPc', 'unitType', 'batchNumber',
            'expiryDate', 'mfgDate', 'composition', 'schedule', 'tabletsPerStrip', 'stripsPerBox',
            'rackShelf', 'wireGauge', 'voltageRating', 'material', 'rollLengthMeters', 'packQuantity',
            'warrantyMonths', 'mrp', 'netWeight', 'casePack', 'isPerishable', 'aisleNumber',
            'machineType', 'modelNumber', 'serialNumber', 'manufacturer', 'horsePower', 'capacity',
            'sparePartNo', 'condition', 'color', 'gender', 'shadeNumber', 'finish', '_id', 'tenantId',
            'createdAt', 'updatedAt', '__v'
        ]);

        const additionalFields = [];
        Object.entries(rawCustomFields).forEach(([k, v]) => {
            if (!presetKeys.has(k) && !standardKeys.has(k) && v !== undefined && v !== null && typeof v !== 'object') {
                additionalFields.push({ id: Math.random().toString(36).substring(2, 9), key: k, value: String(v) });
            }
        });
        setEditCustomFields(additionalFields);

        setEditFormData({
            name: item.name || '',
            barcode: item.barcode || '',
            category: item.category?._id || item.category || '',
            price: item.price || '',
            purchasePrice: item.purchasePrice || '',
            minStockThreshold: item.minStockThreshold || '',
            location: item.location?._id || item.location || '',
            description: item.description || '',
            brand: item.brand || '',
            partNumber: item.partNumber || '',
            size: item.size || '',
            hsn: item.hsn || '',
            pcsPerBox: item.pcsPerBox || '',
            sqFtPerPc: item.sqFtPerPc || '',
            unitType: item.unitType || 'box',
            ...dynamicValues,
        });
    };

    const handleCreateSubmit = async (e) => {
        e.preventDefault();
        setCreateLoading(true);
        try {
            const customFieldsObj = {};
            if (activePreset?.productFields) {
                activePreset.productFields.forEach(f => {
                    if (createFormData[f.name] !== undefined) {
                        customFieldsObj[f.name] = createFormData[f.name];
                    }
                });
            }
            createCustomFields.forEach(f => {
                const k = (f.key || '').trim();
                if (k) {
                    customFieldsObj[k] = f.value;
                }
            });

            const payload = {
                ...createFormData,
                customFields: JSON.stringify(customFieldsObj)
            };

            await createItem(payload);
            setIsCreateModalOpen(false);
            setCreateFormData({
                name: '', barcode: '', category: '', price: '', purchasePrice: '', minStockThreshold: '',
                location: '', description: '', brand: '', partNumber: '', size: '', hsn: '', pcsPerBox: '', sqFtPerPc: '', unitType: 'box'
            });
            setCreateCustomFields([]);
            toast.success("Item created successfully");
        } catch (error) {
            toast.error("Failed to create item");
        } finally {
            setCreateLoading(false);
        }
    };

    const handleUpdateSubmit = async (e) => {
        e.preventDefault();
        setEditLoading(true);
        try {
            const customFieldsObj = {};
            if (activePreset?.productFields) {
                activePreset.productFields.forEach(f => {
                    if (editFormData[f.name] !== undefined) {
                        customFieldsObj[f.name] = editFormData[f.name];
                    }
                });
            }
            editCustomFields.forEach(f => {
                const k = (f.key || '').trim();
                if (k) {
                    customFieldsObj[k] = f.value;
                }
            });

            const payload = {
                ...editFormData,
                customFields: JSON.stringify(customFieldsObj)
            };

            await updateItem(editingItem._id, payload);
            setEditingItem(null);
            setEditCustomFields([]);
            toast.success("Item updated successfully");
        } catch (error) {
            toast.error("Failed to update item");
        } finally {
            setEditLoading(false);
        }
    };

    const loadItems = async () => {
        try {
            const data = await fetchItems(filters);
            if (data && data.pagination) {
                setPagination(data.pagination);
            }
        } catch (error) {
            console.error("Error loading items:", error);
        }
    };

    useEffect(() => {
        if (billingSettings?.industry === 'tiles' && createFormData.size) {
            // Skip auto-calc if a managed size matches (dropdown already handled it)
            if (sizes && sizes.find(s => s.name === createFormData.size)) return;
            const parts = createFormData.size.split(/[x*]/i);
            if (parts.length === 2) {
                const w = parseFloat(parts[0]);
                const h = parseFloat(parts[1]);
                // Only auto-calc for feet-range values (< 50), skip mm/cm values like 2400, 800
                if (!isNaN(w) && !isNaN(h) && w < 50 && h < 50) {
                    setCreateFormData(prev => ({ ...prev, sqFtPerPc: (w * h).toFixed(3) }));
                }
            }
        }
    }, [createFormData.size, billingSettings?.industry]);

    useEffect(() => {
        if (billingSettings?.industry === 'tiles' && editFormData.size) {
            // Skip auto-calc if a managed size matches (dropdown already handled it)
            if (sizes && sizes.find(s => s.name === editFormData.size)) return;
            const parts = editFormData.size.split(/[x*]/i);
            if (parts.length === 2) {
                const w = parseFloat(parts[0]);
                const h = parseFloat(parts[1]);
                // Only auto-calc for feet-range values (< 50), skip mm/cm values like 2400, 800
                if (!isNaN(w) && !isNaN(h) && w < 50 && h < 50) {
                    setEditFormData(prev => ({ ...prev, sqFtPerPc: (w * h).toFixed(3) }));
                }
            }
        }
    }, [editFormData.size, billingSettings?.industry]);

    useEffect(() => {
        loadItems();
        if (fetchLocations) fetchLocations();
        if (fetchHsnCodes) fetchHsnCodes();
    }, [filters]);

    /**
     * Renders industry preset custom fields + user-defined item-specific custom fields
     */
    const renderCustomFieldsSection = (formData, setFormData, customFieldsList, isEdit) => {
        const hasPresetFields = activePreset?.productFields?.length > 0;
        
        // Suggested quick keys for item custom fields
        const suggestions = ['Grade', 'Series', 'Material', 'Pattern', 'Origin', 'Warranty', 'Thickness'];

        const handleChange = (name, value) => {
            setFormData(prev => ({ ...prev, [name]: value }));
        };

        const handleSuggestionClick = (keyName) => {
            const emptyFieldIndex = customFieldsList.findIndex(f => !f.key.trim());
            if (emptyFieldIndex !== -1) {
                handleUpdateCustomField(isEdit, customFieldsList[emptyFieldIndex].id, 'key', keyName);
            } else {
                handleAddCustomField(isEdit, keyName);
            }
        };

        return (
            <FormSection icon="⚙️" title="Custom Fields" color="#fef2f2">
                {/* 1. Industry Preset Dynamic Fields */}
                {hasPresetFields && (
                    <div className="form-grid-3 mb-4">
                        {activePreset.productFields.map((field) => (
                            <FormField key={field.name} label={field.label} required={field.required}>
                                {field.type === 'select' ? (
                                    <select 
                                        value={formData[field.name] || ''} 
                                        onChange={(e) => handleChange(field.name, e.target.value)}
                                        required={field.required}
                                    >
                                        <option value="">Select...</option>
                                        {field.options?.map(opt => <option key={opt} value={opt}>{opt}</option>)}
                                    </select>
                                ) : (
                                    <input
                                        type={field.type || 'text'}
                                        value={formData[field.name] || ''}
                                        onChange={(e) => handleChange(field.name, e.target.value)}
                                        placeholder={field.placeholder || ''}
                                        required={field.required}
                                    />
                                )}
                            </FormField>
                        ))}
                    </div>
                )}

                {/* 2. Additional Item-Specific Custom Fields Header & Add Action */}
                <div className={`pt-4 ${hasPresetFields ? 'border-t border-gray-100' : ''}`}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '8px' }}>
                        <div>
                            <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                                <span style={{ fontWeight: '700', fontSize: '13px', color: '#1e293b' }}>
                                    Additional Item Fields
                                </span>
                                {customFieldsList.length > 0 && (
                                    <span style={{ fontSize: '11px', background: '#e0e7ff', color: '#4338ca', padding: '1px 7px', borderRadius: '12px', fontWeight: '700' }}>
                                        {customFieldsList.length}
                                    </span>
                                )}
                            </div>
                            <p style={{ fontSize: '11px', color: '#64748b', margin: '2px 0 0 0' }}>
                                Create custom attributes specific to this item (e.g. Grade, Series, Material, Origin)
                            </p>
                        </div>
                        <button
                            type="button"
                            onClick={() => handleAddCustomField(isEdit)}
                            style={{
                                display: 'inline-flex',
                                alignItems: 'center',
                                gap: '5px',
                                background: '#f8fafc',
                                border: '1px solid #cbd5e1',
                                padding: '6px 12px',
                                borderRadius: '8px',
                                fontSize: '12px',
                                fontWeight: '700',
                                color: '#2563eb',
                                cursor: 'pointer',
                                transition: 'all 0.15s ease'
                            }}
                            onMouseEnter={(e) => { e.currentTarget.style.background = '#eff6ff'; e.currentTarget.style.borderColor = '#93c5fd'; }}
                            onMouseLeave={(e) => { e.currentTarget.style.background = '#f8fafc'; e.currentTarget.style.borderColor = '#cbd5e1'; }}
                        >
                            <span style={{ fontSize: '14px', lineHeight: 1 }}>+</span> Add Custom Field
                        </button>
                    </div>

                    {/* Quick Suggestions Chips */}
                    <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap', marginBottom: '12px' }}>
                        <span style={{ fontSize: '11px', color: '#94a3b8', fontWeight: '600' }}>Quick add:</span>
                        {suggestions.map(sug => {
                            const alreadyAdded = customFieldsList.some(f => f.key.trim().toLowerCase() === sug.toLowerCase());
                            return (
                                <button
                                    key={sug}
                                    type="button"
                                    onClick={() => handleSuggestionClick(sug)}
                                    disabled={alreadyAdded}
                                    style={{
                                        fontSize: '11px',
                                        padding: '2px 8px',
                                        borderRadius: '6px',
                                        border: '1px solid',
                                        borderColor: alreadyAdded ? '#e2e8f0' : '#cbd5e1',
                                        background: alreadyAdded ? '#f1f5f9' : '#ffffff',
                                        color: alreadyAdded ? '#94a3b8' : '#475569',
                                        cursor: alreadyAdded ? 'not-allowed' : 'pointer',
                                        fontWeight: '500',
                                        transition: 'all 0.15s ease'
                                    }}
                                >
                                    + {sug}
                                </button>
                            );
                        })}
                    </div>

                    {/* Custom Fields List */}
                    {customFieldsList.length === 0 ? (
                        <div style={{
                            padding: '16px',
                            border: '1px dashed #cbd5e1',
                            borderRadius: '10px',
                            background: '#f8fafc',
                            textAlign: 'center',
                            marginTop: '6px'
                        }}>
                            <div style={{ fontSize: '12px', color: '#64748b', marginBottom: '4px' }}>
                                No specific additional fields added yet.
                            </div>
                            <button
                                type="button"
                                onClick={() => handleAddCustomField(isEdit)}
                                style={{
                                    fontSize: '12px',
                                    color: '#2563eb',
                                    background: 'none',
                                    border: 'none',
                                    fontWeight: '700',
                                    cursor: 'pointer',
                                    textDecoration: 'underline'
                                }}
                            >
                                + Click to add a custom field for this item
                            </button>
                        </div>
                    ) : (
                        <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', marginTop: '6px' }}>
                            {customFieldsList.map((field) => (
                                <div
                                    key={field.id}
                                    style={{
                                        display: 'grid',
                                        gridTemplateColumns: '1fr 1fr 36px',
                                        gap: '8px',
                                        alignItems: 'center',
                                        background: '#ffffff',
                                        padding: '8px 10px',
                                        border: '1px solid #e2e8f0',
                                        borderRadius: '8px'
                                    }}
                                >
                                    <div>
                                        <label style={{ display: 'block', fontSize: '10px', fontWeight: '700', color: '#64748b', textTransform: 'uppercase', marginBottom: '2px' }}>
                                            Field Name
                                        </label>
                                        <input
                                            type="text"
                                            value={field.key}
                                            onChange={(e) => handleUpdateCustomField(isEdit, field.id, 'key', e.target.value)}
                                            placeholder="e.g. Grade, Series"
                                            style={{
                                                width: '100%',
                                                padding: '6px 10px',
                                                border: '1px solid #cbd5e1',
                                                borderRadius: '6px',
                                                fontSize: '13px',
                                                fontWeight: '600',
                                                outline: 'none',
                                                boxSizing: 'border-box'
                                            }}
                                            required
                                        />
                                    </div>
                                    <div>
                                        <label style={{ display: 'block', fontSize: '10px', fontWeight: '700', color: '#64748b', textTransform: 'uppercase', marginBottom: '2px' }}>
                                            Value
                                        </label>
                                        <input
                                            type="text"
                                            value={field.value}
                                            onChange={(e) => handleUpdateCustomField(isEdit, field.id, 'value', e.target.value)}
                                            placeholder="e.g. AAA Premium, Glazed"
                                            style={{
                                                width: '100%',
                                                padding: '6px 10px',
                                                border: '1px solid #cbd5e1',
                                                borderRadius: '6px',
                                                fontSize: '13px',
                                                outline: 'none',
                                                boxSizing: 'border-box'
                                            }}
                                        />
                                    </div>
                                    <div style={{ paddingTop: '16px', display: 'flex', justifyContent: 'center' }}>
                                        <button
                                            type="button"
                                            onClick={() => handleRemoveCustomField(isEdit, field.id)}
                                            style={{
                                                background: 'none',
                                                border: 'none',
                                                color: '#ef4444',
                                                cursor: 'pointer',
                                                padding: '4px',
                                                borderRadius: '6px',
                                                fontSize: '14px',
                                                display: 'flex',
                                                alignItems: 'center',
                                                justifyContent: 'center'
                                            }}
                                            title="Remove Field"
                                        >
                                            🗑️
                                        </button>
                                    </div>
                                </div>
                            ))}
                        </div>
                    )}
                </div>
            </FormSection>
        );
    };

        // Helper: avatar color by category
    const avatarColor = (name = '') => {
        const colors = ['avatar-blue','avatar-purple','avatar-green','avatar-orange','avatar-red','avatar-gray'];
        return colors[(name.charCodeAt(0) || 0) % colors.length];
    };

    return (
        <div className="animate-in space-y-5">
            {/* Page Header */}
            <div className="page-header">
                <div>
                    <h1 className="page-title">Inventory</h1>
                    <p className="page-subtitle">Manage your products, stock levels, and pricing</p>
                </div>
                <div style={{display:'flex',gap:'8px'}}>
                    <button className="btn-secondary" onClick={handleExport}>
                        📊 Export CSV
                    </button>
                    <button className="btn-primary" onClick={() => setIsCreateModalOpen(true)}>
                        + Add Item
                    </button>
                </div>
            </div>

            {/* Stat Cards */}
            <div className="stat-cards">
                <div className="stat-card">
                    <div className="stat-card-value">{pagination.totalItems}</div>
                    <div className="stat-card-label">Total Items</div>
                </div>
            </div>

            {/* Filter Bar */}
            <div className="filter-bar">
                <span style={{color:'#94a3b8',fontSize:'14px',marginLeft:'4px'}}>search</span>
                <input
                    type="text"
                    placeholder="Search by name, barcode..."
                    value={filters.search}
                    onChange={(e) => handleSearch(e.target.value)}
                />

                <select
                    value={filters.category}
                    onChange={(e) => setFilters(prev => ({ ...prev, category: e.target.value, page: 1 }))}
                >
                    <option value="">All Categories</option>
                    {categories.map(c => <option key={c._id} value={c._id}>{c.name}</option>)}
                </select>
                <div style={{width:'1px',height:'20px',background:'#e2e8f0',margin:'0 4px'}}></div>
                <select
                    value={filters.location}
                    onChange={(e) => setFilters(prev => ({ ...prev, location: e.target.value, page: 1 }))}
                >
                    <option value="">All Locations</option>
                    {locations.map(l => <option key={l._id} value={l._id}>{l.name}</option>)}
                </select>
                <div style={{width:'1px',height:'20px',background:'#e2e8f0',margin:'0 4px'}}></div>
                <select
                    value={filters.status}
                    onChange={(e) => setFilters(prev => ({ ...prev, status: e.target.value, page: 1 }))}
                >
                    <option value="">All Statuses</option>
                    <option value="In Stock">In Stock</option>
                    <option value="Low Stock">Low Stock</option>
                    <option value="Out of Stock">Out of Stock</option>
                </select>
            </div>

            {/* Main Table */}
            {loading ? (
                <div className="table-wrapper" style={{display:'flex',justifyContent:'center',alignItems:'center',height:'240px'}}>
                    <div style={{width:'40px',height:'40px',border:'3px solid #dbeafe',borderTop:'3px solid #2563eb',borderRadius:'50%',animation:'spin 0.8s linear infinite'}}></div>
                </div>
            ) : items.length === 0 ? (
                <div className="table-wrapper">
                    <EmptyState
                        icon="📦"
                        title="No items found"
                        description="Try adjusting your search or filters, or add a new item."
                        action={<button className="btn-primary" onClick={() => setIsCreateModalOpen(true)}>+ Add Item</button>}
                    />
                </div>
            ) : (
                <div className="table-wrapper">
                    <table className="table-premium">
                        <thead>
                            <tr>
                                <th>Item Details</th>
                                <th>Category</th>
                                <th style={{textAlign:'center'}}>Stock</th>
                                <th>Price</th>
                                <th>Status</th>
                                <th style={{textAlign:'right'}}>Actions</th>
                            </tr>
                        </thead>
                        <tbody>
                            {items.map((item) => {
                                const initial = (item.name || 'P').substring(0,2).toUpperCase();
                                return (
                                    <tr key={item._id}>
                                        <td>
                                            <div style={{display:'flex',alignItems:'center',gap:'12px'}}>
                                                <div className={`avatar ${avatarColor(item.category?.name || '')}`}>{initial}</div>
                                                <div>
                                                    <div style={{fontWeight:'700',color:'#0f172a',fontSize:'14px',display:'flex',alignItems:'center',gap:'6px'}}>
                                                        {item.name}
                                                    </div>
                                                    <div style={{display:'flex',alignItems:'center',gap:'6px',marginTop:'4px',flexWrap:'wrap'}}>
                                                        {item.barcode && <span style={{fontFamily:'monospace',fontSize:'10px',background:'#f8fafc',border:'1px solid #e2e8f0',padding:'2px 6px',borderRadius:'4px',color:'#64748b'}}>{item.barcode}</span>}
                                                        {item.brand && <span className="badge badge-primary">{item.brand}</span>}
                                                        {item.size && <span className="badge badge-purple">{item.size}</span>}
                                                        {item.hsn && <span className="badge badge-gray">HSN:{item.hsn}</span>}
                                                        
                                                        {/* Medical / Pharmacy Badges */}
                                                        {item.batchNumber && (
                                                            <span className="badge badge-primary" title="Batch Number">
                                                                Batch: {item.batchNumber}
                                                            </span>
                                                        )}
                                                        {item.expiryDate && (
                                                            <span className={`badge ${
                                                                new Date(item.expiryDate) < new Date() ? 'badge-danger' :
                                                                (new Date(item.expiryDate) - new Date()) / (1000 * 60 * 60 * 24) < 90 ? 'badge-warning' : 'badge-success'
                                                            }`} title="Expiry Date">
                                                                Exp: {item.expiryDate}
                                                            </span>
                                                        )}
                                                        {item.schedule && (
                                                            <span className="badge badge-purple" title="Drug Schedule">
                                                                {item.schedule}
                                                            </span>
                                                        )}

                                                        {/* Electrical & Hardware Badges */}
                                                        {item.wireGauge && (
                                                            <span className="badge badge-purple" title="Gauge / Specification">
                                                                {item.wireGauge}
                                                            </span>
                                                        )}
                                                        {item.voltageRating && (
                                                            <span className="badge badge-warning" title="Voltage / Rating">
                                                                ⚡ {item.voltageRating}
                                                            </span>
                                                        )}
                                                        {item.rollLengthMeters > 0 && (
                                                            <span className="badge badge-primary" title="Roll Length">
                                                                {item.rollLengthMeters}m / Roll
                                                            </span>
                                                        )}

                                                        {/* Supermarket / FMCG Badges */}
                                                        {item.mrp > 0 && item.mrp > item.price && (
                                                            <span className="badge badge-success" title="MRP Discount">
                                                                MRP {formatCurrency(item.mrp)} ({Math.round(((item.mrp - item.price) / item.mrp) * 100)}% OFF)
                                                            </span>
                                                        )}
                                                        {item.netWeight && (
                                                            <span className="badge badge-gray" title="Weight / Volume">
                                                                ⚖️ {item.netWeight}
                                                            </span>
                                                        )}

                                                        {/* Additional Custom Fields Badges */}
                                                        {item.customFields && (() => {
                                                            const cf = item.customFields instanceof Map ? Object.fromEntries(item.customFields) : (typeof item.customFields === 'object' ? item.customFields : {});
                                                            const presetKeys = new Set((activePreset?.productFields || []).map(f => f.name));
                                                            const entries = Object.entries(cf).filter(([k, v]) => !presetKeys.has(k) && v !== undefined && v !== '' && typeof v !== 'object');
                                                            return entries.map(([k, v]) => (
                                                                <span key={k} className="badge badge-purple" title={`${k}: ${v}`}>
                                                                    {k}: {String(v)}
                                                                </span>
                                                            ));
                                                        })()}
                                                    </div>
                                                </div>
                                            </div>
                                        </td>
                                        <td>
                                            <span style={{background:'#f1f5f9',color:'#475569',padding:'4px 8px',borderRadius:'6px',fontSize:'11px',fontWeight:'600'}}>
                                                {item.category?.name || 'Uncategorized'}
                                            </span>
                                        </td>
                                        <td style={{textAlign:'center'}}>
                                            <div style={{fontSize:'14px',fontWeight:'800',color:'#0f172a'}}>{item.quantity}</div>
                                            <div style={{fontSize:'10px',color:'#94a3b8',fontWeight:'700',textTransform:'uppercase'}}>{item.unitType || 'BOX'}</div>
                                        </td>
                                        <td>
                                            <div style={{fontSize:'14px',fontWeight:'800',color:'#0f172a'}}>{formatCurrency(item.price)}</div>
                                            {item.purchasePrice > 0 && <div style={{fontSize:'10px',color:'#94a3b8',textDecoration:'line-through'}}>{formatCurrency(item.purchasePrice)}</div>}
                                        </td>
                                        <td>
                                            <span className={`badge ${item.stockStatus === 'In Stock' ? 'badge-success' : item.stockStatus === 'Low Stock' ? 'badge-warning' : 'badge-danger'}`}>
                                                {item.stockStatus}
                                            </span>
                                        </td>
                                        <td style={{textAlign:'right'}}>
                                            <div style={{display:'flex',justifyContent:'flex-end',gap:'4px'}}>
                                                <button className="btn-icon edit" onClick={() => handleEdit(item)} title="Edit">✏️</button>
                                                <button className="btn-icon delete" onClick={() => confirmDelete(item._id)} title="Delete">🗑️</button>
                                            </div>
                                        </td>
                                    </tr>
                                );
                            })}
                        </tbody>
                    </table>

                    {/* Pagination */}
                    {pagination.totalItems > 0 && (
                        <div className="pagination">
                            <div className="pagination-info">
                                Showing {(pagination.currentPage - 1) * filters.limit + 1}–{Math.min(pagination.currentPage * filters.limit, pagination.totalItems)} of {pagination.totalItems}
                            </div>
                            <div className="pagination-controls">
                                <button className="page-btn" onClick={() => handlePageChange(pagination.currentPage - 1)} disabled={pagination.currentPage === 1}>‹</button>
                                <span className="page-btn active">{pagination.currentPage} / {pagination.totalPages}</span>
                                <button className="page-btn" onClick={() => handlePageChange(pagination.currentPage + 1)} disabled={pagination.currentPage === pagination.totalPages}>›</button>
                            </div>
                        </div>
                    )}
                </div>
            )}

            {/* Create Item Drawer */}
            <Drawer
                open={isCreateModalOpen}
                onClose={() => setIsCreateModalOpen(false)}
                title="Add New Item"
                subtitle="Fill in the details to add a new inventory item"
                size="lg"
                footer={
                    <>
                        <button type="button" className="btn-secondary" onClick={() => setIsCreateModalOpen(false)}>Cancel</button>
                        <button type="submit" form="create-item-form" className="btn-primary" disabled={createLoading}>
                            {createLoading ? 'Adding...' : '+ Add Item'}
                        </button>
                    </>
                }
            >
                <form id="create-item-form" onSubmit={handleCreateSubmit}>
                    <FormSection icon="📦" title="Basic Information" color="#eff6ff">
                        <div className="form-grid-2">
                            <FormField label="Item Name" required>
                                <input required type="text" value={createFormData.name} onChange={(e) => setCreateFormData({ ...createFormData, name: e.target.value })} placeholder="e.g. Premium Floor Tile" />
                            </FormField>
                            <FormField label="Category" required>
                                <select required value={createFormData.category} onChange={(e) => setCreateFormData({ ...createFormData, category: e.target.value })}>
                                    <option value="">Select Category</option>
                                    {categories.map((c) => <option key={c._id} value={c._id}>{c.name}</option>)}
                                </select>
                            </FormField>
                            <FormField label={`Selling Price (${currencySymbol})`} required>
                                <input required type="number" step="0.01" value={createFormData.price} onChange={(e) => setCreateFormData({ ...createFormData, price: e.target.value })} placeholder="0.00" />
                            </FormField>
                            <FormField label={`Purchase Price (${currencySymbol})`}>
                                <input type="number" step="0.01" value={createFormData.purchasePrice} onChange={(e) => setCreateFormData({ ...createFormData, purchasePrice: e.target.value })} placeholder="0.00" />
                            </FormField>
                            <FormField label="Barcode">
                                <input type="text" value={createFormData.barcode} onChange={(e) => setCreateFormData({ ...createFormData, barcode: e.target.value })} placeholder="Scan or type barcode" />
                            </FormField>
                            <FormField label="Description" className="form-full">
                                <textarea rows="2" value={createFormData.description} onChange={(e) => setCreateFormData({ ...createFormData, description: e.target.value })} placeholder="Item details..." />
                            </FormField>
                        </div>
                    </FormSection>

                    <FormSection icon="📊" title="Stock Settings" color="#f0fdf4">
                        <div className="form-grid-3">
                            <FormField label="Min Stock Threshold">
                                <input type="number" value={createFormData.minStockThreshold} onChange={(e) => setCreateFormData({ ...createFormData, minStockThreshold: e.target.value })} placeholder="10" />
                            </FormField>
                            <FormField label="Base Unit Type">
                                <select value={createFormData.unitType} onChange={(e) => setCreateFormData({ ...createFormData, unitType: e.target.value })}>
                                    <option value="box">Box</option>
                                    <option value="pcs">Pieces (Pcs)</option>
                                    <option value="coils">Coils / Rolls (Wire/Pipes)</option>
                                    <option value="meters">Meters (M)</option>
                                    <option value="strips">Strips (Pharmacy)</option>
                                    <option value="tablets">Tablets / Capsules</option>
                                    <option value="sqft">Sq.Ft (Tiles)</option>
                                    <option value="kg">Kilograms (Kg)</option>
                                    <option value="grams">Grams (g)</option>
                                    <option value="liters">Liters (L)</option>
                                    <option value="packets">Packets / Packs</option>
                                    <option value="cartons">Cartons / Cases</option>
                                </select>
                            </FormField>
                            <FormField label="Location">
                                <select value={createFormData.location} onChange={(e) => setCreateFormData({ ...createFormData, location: e.target.value })}>
                                    <option value="">Select Location</option>
                                    {locations.map((l) => <option key={l._id} value={l._id}>{l.name}</option>)}
                                </select>
                            </FormField>
                        </div>
                    </FormSection>

                    {renderCustomFieldsSection(createFormData, setCreateFormData, createCustomFields, false)}
                </form>
            </Drawer>

            {/* Edit Item Drawer */}
            <Drawer
                open={!!editingItem}
                onClose={() => setEditingItem(null)}
                title="Edit Item"
                subtitle={editingItem ? `Editing details for ${editingItem.name}` : ''}
                size="lg"
                footer={
                    <>
                        <button type="button" className="btn-secondary" onClick={() => setEditingItem(null)}>Cancel</button>
                        <button type="submit" form="edit-item-form" className="btn-primary" disabled={editLoading}>
                            {editLoading ? 'Saving...' : '✓ Save Changes'}
                        </button>
                    </>
                }
            >
                <form id="edit-item-form" onSubmit={handleUpdateSubmit}>
                    <FormSection icon="📦" title="Basic Information" color="#eff6ff">
                        <div className="form-grid-2">
                            <FormField label="Item Name" required>
                                <input required type="text" value={editFormData.name} onChange={(e) => setEditFormData({ ...editFormData, name: e.target.value })} placeholder="e.g. Premium Floor Tile" />
                            </FormField>
                            <FormField label="Category" required>
                                <select required value={editFormData.category} onChange={(e) => setEditFormData({ ...editFormData, category: e.target.value })}>
                                    <option value="">Select Category</option>
                                    {categories.map((c) => <option key={c._id} value={c._id}>{c.name}</option>)}
                                </select>
                            </FormField>
                            <FormField label={`Selling Price (${currencySymbol})`} required>
                                <input required type="number" step="0.01" value={editFormData.price} onChange={(e) => setEditFormData({ ...editFormData, price: e.target.value })} placeholder="0.00" />
                            </FormField>
                            <FormField label={`Purchase Price (${currencySymbol})`}>
                                <input type="number" step="0.01" value={editFormData.purchasePrice} onChange={(e) => setEditFormData({ ...editFormData, purchasePrice: e.target.value })} placeholder="0.00" />
                            </FormField>
                            <FormField label="Barcode">
                                <input type="text" value={editFormData.barcode} onChange={(e) => setEditFormData({ ...editFormData, barcode: e.target.value })} placeholder="Scan or type barcode" />
                            </FormField>
                            <FormField label="Description" className="form-full">
                                <textarea rows="2" value={editFormData.description} onChange={(e) => setEditFormData({ ...editFormData, description: e.target.value })} placeholder="Item details..." />
                            </FormField>
                        </div>
                    </FormSection>

                    <FormSection icon="📊" title="Stock Settings" color="#f0fdf4">
                        <div className="form-grid-3">
                            <FormField label="Min Stock Threshold">
                                <input type="number" value={editFormData.minStockThreshold} onChange={(e) => setEditFormData({ ...editFormData, minStockThreshold: e.target.value })} placeholder="10" />
                            </FormField>
                            <FormField label="Base Unit Type">
                                <select value={editFormData.unitType} onChange={(e) => setEditFormData({ ...editFormData, unitType: e.target.value })}>
                                    <option value="box">Box</option>
                                    <option value="pcs">Pieces (Pcs)</option>
                                    <option value="coils">Coils / Rolls (Wire/Pipes)</option>
                                    <option value="meters">Meters (M)</option>
                                    <option value="strips">Strips (Pharmacy)</option>
                                    <option value="tablets">Tablets / Capsules</option>
                                    <option value="sqft">Sq.Ft (Tiles)</option>
                                    <option value="kg">Kilograms (Kg)</option>
                                    <option value="grams">Grams (g)</option>
                                    <option value="liters">Liters (L)</option>
                                    <option value="packets">Packets / Packs</option>
                                    <option value="cartons">Cartons / Cases</option>
                                </select>
                            </FormField>
                            <FormField label="Location">
                                <select value={editFormData.location} onChange={(e) => setEditFormData({ ...editFormData, location: e.target.value })}>
                                    <option value="">Select Location</option>
                                    {locations.map((l) => <option key={l._id} value={l._id}>{l.name}</option>)}
                                </select>
                            </FormField>
                        </div>
                    </FormSection>

                    {renderCustomFieldsSection(editFormData, setEditFormData, editCustomFields, true)}
                </form>
            </Drawer>
        </div>
    );
};

export default Inventory;
