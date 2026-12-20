const express = require('express');
const auth = require('../services/auth');
const albumService = require('../services/album');

const router = express.Router();

// 1. Albüm Listesi
router.get('/api/albums', auth.requireAuth, (req, res) => {
    try {
        const albums = albumService.getAlbums();
        res.json({ success: true, albums });
    } catch (err) {
        console.error('[Hata] Albüm listesi alınamadı:', err.message);
        res.status(500).json({ success: false, error: 'Albümler alınamadı.' });
    }
});

// 2. Yeni Albüm Oluştur
router.post('/api/albums', auth.requireAuth, (req, res) => {
    try {
        const payload = req.body || {};
        const album = albumService.createAlbum(payload);
        res.status(201).json({ success: true, album });
    } catch (err) {
        res.status(400).json({ success: false, error: err.message || 'Albüm oluşturulamadı.' });
    }
});

// 3. Tekil Albüm Detayı
router.get('/api/albums/:id', auth.requireAuth, (req, res) => {
    try {
        const album = albumService.getAlbum(req.params.id);
        if (!album) {
            return res.status(404).json({ success: false, error: 'Albüm bulunamadı.' });
        }
        res.json({ success: true, album });
    } catch (err) {
        res.status(500).json({ success: false, error: 'Albüm detayı alınamadı.' });
    }
});

// 4. Albüm Güncelle
router.put('/api/albums/:id', auth.requireAuth, (req, res) => {
    try {
        const updated = albumService.updateAlbum(req.params.id, req.body || {});
        if (!updated) {
            return res.status(404).json({ success: false, error: 'Albüm bulunamadı.' });
        }
        res.json({ success: true, album: updated });
    } catch (err) {
        res.status(400).json({ success: false, error: err.message || 'Albüm güncellenemedi.' });
    }
});

// 5. Albüm Sil
router.delete('/api/albums/:id', auth.requireAuth, (req, res) => {
    try {
        const ok = albumService.deleteAlbum(req.params.id);
        if (!ok) {
            return res.status(404).json({ success: false, error: 'Albüm bulunamadı.' });
        }
        res.json({ success: true });
    } catch (err) {
        res.status(500).json({ success: false, error: 'Albüm silinemedi.' });
    }
});

// 6. Albüm Günlük Rotasyon Durumu Değiştir (Açık/Kapalı)
router.post('/api/albums/:id/toggle', auth.requireAuth, (req, res) => {
    try {
        const updated = albumService.toggleAlbumDailyRotation(req.params.id);
        if (!updated) {
            return res.status(404).json({ success: false, error: 'Albüm bulunamadı.' });
        }
        res.json({
            success: true,
            album: updated,
            isActive: updated.isActive,
            isDailyRotation: updated.isDailyRotation
        });
    } catch (err) {
        res.status(500).json({ success: false, error: 'Albüm günlük rotasyon durumu değiştirilemedi.' });
    }
});

// 7. Albüme Medya Ekle
router.post('/api/albums/:id/media', auth.requireAuth, (req, res) => {
    try {
        const files = req.body && req.body.mediaFiles;
        if (!files || (!Array.isArray(files) && typeof files !== 'string')) {
            return res.status(400).json({ success: false, error: 'Geçerli medya dosyası belirtilmedi.' });
        }
        const updated = albumService.addMediaToAlbum(req.params.id, files);
        if (!updated) {
            return res.status(404).json({ success: false, error: 'Albüm bulunamadı.' });
        }
        res.json({ success: true, album: updated });
    } catch (err) {
        res.status(400).json({ success: false, error: err.message || 'Medya eklenemedi.' });
    }
});

// 8. Albümden Medya Çıkar
router.delete('/api/albums/:id/media/:filename', auth.requireAuth, (req, res) => {
    try {
        const updated = albumService.removeMediaFromAlbum(req.params.id, req.params.filename);
        if (!updated) {
            return res.status(404).json({ success: false, error: 'Albüm bulunamadı.' });
        }
        res.json({ success: true, album: updated });
    } catch (err) {
        res.status(500).json({ success: false, error: 'Medya albümden çıkarılamadı.' });
    }
});

module.exports = router;
