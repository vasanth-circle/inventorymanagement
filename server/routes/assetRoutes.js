import express from 'express';
import multer from 'multer';
import {
    getAssets,
    getAssetById,
    createAsset,
    updateAsset,
    deleteAsset,
    getAssetStats,
    addMaintenanceLog,
    getAllMaintenanceLogs,
    recordCustodyHandover,
    disposeAsset,
    generateAssetQRCode,
    calculateAssetDepreciation,
    downloadAssetTemplate,
    bulkImportAssets
} from '../controllers/assetController.js';

const router = express.Router();

// Memory storage for bulk import uploads
const upload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: 10 * 1024 * 1024 }
});

// Non-parameterized routes first
router.get('/dashboard', getAssetStats);
router.get('/maintenance/all', getAllMaintenanceLogs);
router.get('/template', downloadAssetTemplate);
router.post('/bulk-import', upload.single('file'), bulkImportAssets);

router.route('/')
    .get(getAssets)
    .post(createAsset);

// Parameterized routes
router.get('/:id/qrcode', generateAssetQRCode);
router.post('/:id/custody', recordCustodyHandover);
router.post('/:id/dispose', disposeAsset);
router.post('/:id/depreciate', calculateAssetDepreciation);
router.post('/:id/maintenance', addMaintenanceLog);

router.route('/:id')
    .get(getAssetById)
    .put(updateAsset)
    .delete(deleteAsset);

export default router;
