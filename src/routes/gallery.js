const express = require('express');
const fs = require('fs');
const path = require('path');
const cfg = require('../config');
const activity = require('../services/activity');
const album = require('../services/album');
const auth = require('../services/auth');
const broadcast = require('../services/broadcast');
const media = require('../services/media');
const playlist = require('../services/playlist');
const settings = require('../services/settings');
const slideshow = require('../services/slideshow');
const state = require('../state');

const router = express.Router();

// 1. Resim Listesi
router.get('/api/images', auth.requireAuth, (req, res) => {
    fs.readdir(cfg.IMAGES_DIR, (err, files) => {
        if (err) return res.status(500).json({ error: "Klasör okunamadı" });
        const images = media.listImageFiles(files);
        res.json(images);
    });
});

router.get('/api/gallery', auth.requireAuth, (req, res) => {
    fs.readdir(cfg.IMAGES_DIR, (err, files) => {
        if (err) return res.status(500).json({ error: 'Galeri okunamadı.' });
        const images = media.listImageFiles(files);
        const availableSet = new Set(images);
        const albumActiveImages = album.getActiveAlbumMediaFiles().filter(f => availableSet.has(f));
        const rawLocked = album.getDailyRotationLockedFiles();
        const dailyRotationLockedFiles = {};
        for (const [fileName, info] of Object.entries(rawLocked)) {
            if (availableSet.has(fileName)) {
                dailyRotationLockedFiles[fileName] = info;
            }
        }
        const rawAlbumMap = album.getMediaAlbumMap();
        const mediaAlbumMap = {};
        for (const [fileName, info] of Object.entries(rawAlbumMap)) {
            if (availableSet.has(fileName)) {
                mediaAlbumMap[fileName] = info;
            }
        }
        const dailyRotationAlbums = album.getDailyRotationAlbums();
        res.json({
            images,
            selectedImages: images.filter(fileName => state.selectedImageFiles.has(fileName)),
            albumActiveImages,
            dailyRotationLockedFiles,
            mediaAlbumMap,
            dailyRotationAlbums,
            metadata: state.mediaMetadata
        });
    });
});

router.get('/api/dashboard-stats', auth.requireAuth, (req, res) => {
    fs.readdir(cfg.IMAGES_DIR, (err, files) => {
        if (err) return res.status(500).json({ error: 'Galeri istatistikleri okunamadı.' });
        const images = media.listImageFiles(files);
        const availableImages = new Set(images);
        const selectedImages = playlist.getActiveSelectedImages();
        const latestImage = state.lastBroadcast.fileName && availableImages.has(state.lastBroadcast.fileName)
            ? state.lastBroadcast.fileName
            : null;

        res.json({
            connectedClients: broadcast.getConnectedClientCount(),
            imageCount: images.length,
            selectedImageCount: selectedImages.length,
            slideInterval: settings.getSlideIntervalSec(),
            idleTimeout: settings.getIdleTimeoutSec(),
            imageFit: settings.getImageFitMode(),
            showInfoBar: settings.getShowInfoBar(),
            transitionEffect: settings.getTransitionEffect(),
            slideshowOrder: settings.getSlideshowOrder(),
            latestImage,
            latestBroadcastAt: state.lastBroadcast.time || null,
            uptimeSeconds: Math.floor((Date.now() - cfg.serverStartedAt) / 1000),
            isPaused: state.isPlaybackPaused,
            isPinned: state.isImagePinned,
            recentActivities: state.activityLog.slice(0, 10)
        });
    });
});

router.put('/api/gallery/selection', auth.requireAuth, (req, res) => {
    const requestedImages = req.body && req.body.selectedImages;
    if (!Array.isArray(requestedImages)
        || requestedImages.some(fileName => typeof fileName !== 'string'
            || path.basename(fileName) !== fileName
            || !media.isSupportedImage(fileName))) {
        return res.status(400).json({ success: false, error: 'Görsel seçimi geçersiz.' });
    }

    fs.readdir(cfg.IMAGES_DIR, (err, files) => {
        if (err) return res.status(500).json({ error: 'Galeri okunamadı.' });
        const availableImages = new Set(media.listImageFiles(files));
        if (requestedImages.some(fileName => !availableImages.has(fileName))) {
            return res.status(400).json({ success: false, error: 'Seçilen görsellerden bazıları artık mevcut değil.' });
        }

        const rawLocked = album.getDailyRotationLockedFiles();
        const dailyRotationLockedFiles = {};
        for (const [fileName, info] of Object.entries(rawLocked)) {
            if (availableImages.has(fileName)) {
                dailyRotationLockedFiles[fileName] = info;
            }
        }
        // Günlük rotasyon modundaki albümlere bağlı medyalar manuel galeri seçimine eklenemez veya çıkarılamaz
        const selection = [...new Set(requestedImages)].filter(fileName => !dailyRotationLockedFiles[fileName]);
        const removedAlbumImages = Array.isArray(req.body && req.body.removedAlbumImages)
            ? req.body.removedAlbumImages.filter(f => typeof f === 'string' && path.basename(f) === f && !dailyRotationLockedFiles[f])
            : [];
        if (removedAlbumImages.length > 0) {
            album.deselectMediaFromActiveAlbums(removedAlbumImages);
        }
        try {
            playlist.saveSelectedImages(selection);
        } catch (error) {
            console.error('[⚠️ Galeri seçimi kaydedilemedi]:', error);
            return res.status(500).json({ success: false, error: 'Galeri seçimi kaydedilemedi.' });
        }
        state.currentImageIndex = 0;
        slideshow.restartSlideshowTimer();
        const activeList = playlist.getActiveSelectedImages();
        activity.logActivity('gallery', 'Yayındaki görsel seçimi güncellendi', `${activeList.length} görsel yayında`);
        if (activeList.length > 0) {
            broadcast.broadcastDashboardUpdate();
            if (!state.lastBroadcast.fileName || !activeList.includes(state.lastBroadcast.fileName)) {
                state.currentImageIndex = 1 % activeList.length;
                if (!state.isPlaybackPaused && !state.isImagePinned) {
                    slideshow.broadcastImage(activeList[0]);
                } else {
                    state.lastBroadcast = { fileName: activeList[0], time: Date.now() };
                    broadcast.broadcastStreamStatus({ currentImage: activeList[0] });
                }
            } else {
                broadcast.broadcastStreamStatus({ currentImage: state.lastBroadcast.fileName });
            }
        } else {
            broadcast.clearCurrentBroadcast();
        }
        const albumActiveImages = album.getActiveAlbumMediaFiles().filter(f => availableImages.has(f));
        const rawAlbumMap = album.getMediaAlbumMap();
        const mediaAlbumMap = {};
        for (const [fileName, info] of Object.entries(rawAlbumMap)) {
            if (availableImages.has(fileName)) {
                mediaAlbumMap[fileName] = info;
            }
        }
        const dailyRotationAlbums = album.getDailyRotationAlbums();
        res.json({ success: true, selectedImages: selection, albumActiveImages, dailyRotationLockedFiles, mediaAlbumMap, dailyRotationAlbums });
    });
});

module.exports = router;
