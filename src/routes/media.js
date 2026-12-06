const express = require('express');
const fs = require('fs');
const path = require('path');
const sharp = require('sharp');
const cfg = require('../config');
const activity = require('../services/activity');
const auth = require('../services/auth');
const broadcast = require('../services/broadcast');
const media = require('../services/media');
const playlist = require('../services/playlist');
const slideshow = require('../services/slideshow');
const state = require('../state');

const router = express.Router();

// Küçük Önizleme (Thumbnail) Servisi
router.get('/thumbnails/:name', async (req, res) => {
    const fileName = req.params.name;
    if (path.basename(fileName) !== fileName || !media.isSupportedMedia(fileName)) {
        return res.status(400).send('Geçersiz dosya');
    }

    const origPath = path.join(cfg.IMAGES_DIR, fileName);
    if (!fs.existsSync(origPath)) {
        return res.status(404).send('Medya bulunamadı');
    }

    if (media.isVideoFile(fileName)) {
        // Gerçek video kapak görseli varsa JPEG olarak döndür
        const coverCandidates = [
            path.join(cfg.THUMBNAILS_DIR, fileName + '.jpg'),
            path.join(cfg.THUMBNAILS_DIR, fileName.replace(/\.mp4$/i, '.jpg')),
            path.join(cfg.THUMBNAILS_DIR, fileName)
        ];
        for (const candidate of coverCandidates) {
            if (fs.existsSync(candidate) && fs.statSync(candidate).size > 0) {
                res.setHeader('Content-Type', 'image/jpeg');
                res.setHeader('Cache-Control', 'public, max-age=86400');
                return res.sendFile(candidate);
            }
        }

        // Kapak görseli henüz oluşturulmadıysa SVG şablonuna düş
        const meta = state.mediaMetadata[fileName];
        const durSec = meta && meta.duration ? Math.round(meta.duration) : null;
        const durText = durSec ? `${Math.floor(durSec / 60)}:${(durSec % 60).toString().padStart(2, '0')}` : 'MP4';
        const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 180" width="320" height="180">
  <defs>
    <linearGradient id="bg" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="#0f172a"/>
      <stop offset="100%" stop-color="#1e293b"/>
    </linearGradient>
  </defs>
  <rect width="320" height="180" fill="url(#bg)"/>
  <circle cx="160" cy="80" r="30" fill="#2563eb" fill-opacity="0.9"/>
  <polygon points="153,68 173,80 153,92" fill="#ffffff"/>
  <rect x="110" y="128" width="100" height="26" rx="13" fill="#020617" stroke="#334155"/>
  <text x="160" y="145" fill="#f8fafc" font-family="system-ui, -apple-system, sans-serif" font-size="12" font-weight="700" text-anchor="middle">▶ ${durText}</text>
</svg>`.trim();
        res.setHeader('Content-Type', 'image/svg+xml');
        res.setHeader('Cache-Control', 'public, max-age=10');
        return res.send(svg);
    }

    const thumbPath = path.join(cfg.THUMBNAILS_DIR, fileName);
    if (fs.existsSync(thumbPath)) {
        res.setHeader('Cache-Control', 'public, max-age=86400');
        return res.sendFile(thumbPath);
    }

    try {
        await media.generateThumbnail(fileName);
        if (fs.existsSync(thumbPath)) {
            res.setHeader('Cache-Control', 'public, max-age=86400');
            return res.sendFile(thumbPath);
        }
    } catch (err) {
        console.error(`[!] Thumbnail servisi hatası (${fileName}):`, err.message);
    }
    res.sendFile(origPath);
});

// 2. Yeni Resim Yükle (100MB sınır, Magic Bytes doğrulaması, sıfır ağır işlemci yükü)
router.post('/api/upload', auth.requireAuth, (req, res) => {
    media.upload.single('image')(req, res, async (err) => {
        if (err) {
            if (err.code === 'LIMIT_FILE_SIZE') {
                return res.status(400).json({
                    success: false,
                    error: 'Dosya boyutu 100 MB sınırını aşıyor.'
                });
            }
            if (err.code === 'INVALID_FILE_TYPE') {
                return res.status(400).json({
                    success: false,
                    error: 'Yalnızca JPG, JPEG, PNG ve WebP formatında görseller yüklenebilir.'
                });
            }
            return res.status(400).json({
                success: false,
                error: 'Yükleme hatası: ' + err.message
            });
        }

        if (!req.file) {
            return res.status(400).json({
                success: false,
                error: 'Yüklenecek görsel bulunamadı.'
            });
        }

        const ext = path.extname(req.file.originalname).toLowerCase();
        const expectedType = media.supportedMediaTypes[ext];
        if (!expectedType) {
            try { await fs.promises.unlink(req.file.path); } catch (e) {}
            return res.status(400).json({ success: false, error: 'Desteklenmeyen dosya uzantısı.' });
        }

        // 1. Magic Bytes (Dosya İmzası) Doğrulaması (< 0.1ms, sıfır CPU/RAM yükü)
        const isValidMagic = media.verifyImageMagicBytes(req.file.path, expectedType.format);
        if (!isValidMagic) {
            try { await fs.promises.unlink(req.file.path); } catch (e) {}
            return res.status(400).json({
                success: false,
                error: 'Dosya içeriği geçersiz veya sahte. Dosya başlık imzası medya türüyle uyuşmuyor.'
            });
        }

        if (expectedType.isVideo) {
            // Video Kodek Uyumluluk Kontrolü (H.264 / AVC gereklidir)
            const codec = media.inspectMp4VideoCodec(req.file.path);
            if (codec === 'hvc1' || codec === 'hev1') {
                try { await fs.promises.unlink(req.file.path); } catch (e) {}
                return res.status(400).json({
                    success: false,
                    error: 'Yüklenen video H.265 (HEVC) formatında. Tüm Windows istemcilerde sorunsuz oynatılabilmesi için video H.264 (AVC) formatında olmalıdır.'
                });
            }
            if (codec === 'av01') {
                try { await fs.promises.unlink(req.file.path); } catch (e) {}
                return res.status(400).json({
                    success: false,
                    error: 'Yüklenen video AV1 formatında. Tüm Windows istemcilerde sorunsuz oynatılabilmesi için video H.264 (AVC) formatında olmalıdır.'
                });
            }
            if (codec === 'vp09') {
                try { await fs.promises.unlink(req.file.path); } catch (e) {}
                return res.status(400).json({
                    success: false,
                    error: 'Yüklenen video VP9 formatında. Tüm Windows istemcilerde sorunsuz oynatılabilmesi için video H.264 (AVC) formatında olmalıdır.'
                });
            }

            // Video Süre Kontrolü (Maksimum 60 Saniye - doğrudan sunucu MP4 atom ayrıştırıcı ile)
            let duration = media.parseMp4Duration(req.file.path);
            if (!duration || isNaN(duration) || duration <= 0) {
                // İstemci süresi güvenilmez: yalnızca makul bir bit hızıyla (<= 12.5 MB/sn) uyumluysa kabul edilir
                const claimed = parseFloat(req.body && req.body.duration);
                if (claimed > 0 && Number.isFinite(claimed) && req.file.size / claimed <= 12.5 * 1024 * 1024) {
                    duration = claimed;
                }
            }

            if (!duration || isNaN(duration) || duration <= 0) {
                try { await fs.promises.unlink(req.file.path); } catch (e) {}
                return res.status(400).json({
                    success: false,
                    error: 'Video süresi okunamadı. Dosya geçerli bir MP4 olmalıdır.'
                });
            }

            if (duration > media.MAX_VIDEO_DURATION_SEC) {
                try { await fs.promises.unlink(req.file.path); } catch (e) {}
                return res.status(400).json({
                    success: false,
                    error: `Video süresi maksimum ${media.MAX_VIDEO_DURATION_SEC} saniye olabilir. (Yüklenen video: ${Math.round(duration)} sn)`
                });
            }

            const finalDuration = Math.round(duration * 100) / 100;
            const videoRes = media.inspectMp4Resolution(req.file.path);
            let warning = null;
            if (videoRes && videoRes.width > 0 && videoRes.height > 0) {
                const maxDim = Math.max(videoRes.width, videoRes.height);
                const minDim = Math.min(videoRes.width, videoRes.height);
                if (maxDim > 2048 || minDim > 1152) {
                    warning = `Yüklenen video 2K çözünürlüğünden büyüktür (${videoRes.width}x${videoRes.height}). İstemci cihazlarda takılma yaşamamak ve en akıcı oynatma için 1080p (1920x1080) formatı önerilir.`;
                    console.log(`[⚠️ Video Uyarısı] ${req.file.filename}: ${warning}`);
                    activity.logActivity('upload', '2K Üstü Video Uyarısı', `${req.file.originalname || req.file.filename} (${videoRes.width}x${videoRes.height})`);
                }
            }

            state.mediaMetadata[req.file.filename] = {
                duration: finalDuration,
                isVideo: true,
                codec: codec || (videoRes && videoRes.codec) || 'avc1',
                width: videoRes ? videoRes.width : undefined,
                height: videoRes ? videoRes.height : undefined,
                warning: warning || undefined,
                size: req.file.size,
                uploadedAt: new Date().toISOString()
            };
            media.saveMediaMetadata();
        } else {
            // Görsel Başlık ve Boyut Doğrulaması (Sharp metadata)
            let metadata;
            try {
                metadata = await sharp(req.file.path).metadata();
            } catch (error) {
                try { await fs.promises.unlink(req.file.path); } catch (e) {}
                return res.status(400).json({ success: false, error: 'Görsel başlık bilgisi okunamadı veya dosya bozuk.' });
            }

            if (!metadata || metadata.format !== expectedType.format) {
                try { await fs.promises.unlink(req.file.path); } catch (e) {}
                return res.status(400).json({ success: false, error: 'Dosya uzantısı ile görsel formatı eşleşmiyor.' });
            }

            // Decompression bomb (Piksel taşması) koruması: Maksimum 64 Megapiksel
            if (metadata.width && metadata.height && (metadata.width * metadata.height > 64000000)) {
                try { await fs.promises.unlink(req.file.path); } catch (e) {}
                return res.status(400).json({
                    success: false,
                    error: 'Görsel çözünürlüğü aşırı yüksek (maksimum 64 megapiksel).'
                });
            }
        }

        // Orijinal dosya olduğu gibi korunur (ağır yeniden sıkıştırma yapılmaz, sistem yorulmaz)
        // Arka planda küçük önizleme (thumbnail) oluşturulur
        media.generateThumbnail(req.file.filename).catch(() => {});
        activity.logActivity('upload', 'Yeni görsel yüklendi', req.file.originalname || req.file.filename);
        const uploadWarn = (expectedType.isVideo && state.mediaMetadata[req.file.filename]) ? state.mediaMetadata[req.file.filename].warning : undefined;
        res.json({ success: true, fileName: req.file.filename, warning: uploadWarn });
    });
});

// Video Kapak Görseli (Thumbnail / Poster) Kaydetme API'si
router.post('/api/media/cover/:name', auth.requireAuth, express.raw({ type: ['image/jpeg', 'image/png'], limit: '10mb' }), (req, res) => {
    const fileName = req.params.name;
    if (path.basename(fileName) !== fileName || !media.isVideoFile(fileName)) {
        return res.status(400).json({ success: false, error: 'Geçersiz video dosyası.' });
    }
    const origPath = path.join(cfg.IMAGES_DIR, fileName);
    if (!fs.existsSync(origPath)) {
        return res.status(404).json({ success: false, error: 'Video dosyası bulunamadı.' });
    }
    if (!Buffer.isBuffer(req.body) || req.body.length === 0) {
        return res.status(400).json({ success: false, error: 'Kapak görsel verisi boş veya desteklenmeyen biçimde (JPEG/PNG gerekli).' });
    }
    const isJpeg = req.body[0] === 0xFF && req.body[1] === 0xD8 && req.body[2] === 0xFF;
    const isPng = req.body.length > 8 && req.body.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]));
    if (!isJpeg && !isPng) {
        return res.status(400).json({ success: false, error: 'Kapak görseli geçerli bir JPEG veya PNG değil.' });
    }

    try {
        const targetPath = path.join(cfg.THUMBNAILS_DIR, fileName + '.jpg');
        fs.writeFileSync(targetPath, req.body);
        return res.json({ success: true, fileName: fileName + '.jpg' });
    } catch (e) {
        return res.status(500).json({ success: false, error: 'Kapak görseli kaydedilemedi.' });
    }
});

// 3. Resim Sil
router.delete('/api/images/:name', auth.requireAuth, (req, res) => {
    if (path.basename(req.params.name) !== req.params.name || !media.isSupportedImage(req.params.name)) {
        return res.status(400).json({ error: 'Görsel adı geçersiz.' });
    }
    const filePath = path.join(cfg.IMAGES_DIR, req.params.name);
    if (fs.existsSync(filePath)) {
        fs.unlinkSync(filePath);
        const thumbPath = path.join(cfg.THUMBNAILS_DIR, req.params.name);
        const thumbJpg = path.join(cfg.THUMBNAILS_DIR, req.params.name + '.jpg');
        if (fs.existsSync(thumbPath)) {
            try { fs.unlinkSync(thumbPath); } catch (e) {}
        }
        if (fs.existsSync(thumbJpg)) {
            try { fs.unlinkSync(thumbJpg); } catch (e) {}
        }
        if (state.mediaMetadata[req.params.name]) {
            delete state.mediaMetadata[req.params.name];
            try { media.saveMediaMetadata(); } catch (e) {}
        }
        if (state.selectedImageFiles.has(req.params.name)) {
            playlist.saveSelectedImages([...state.selectedImageFiles].filter(fileName => fileName !== req.params.name));
        }
        try {
            const album = require('../services/album');
            album.removeMediaFromAllAlbums(req.params.name);
        } catch (e) {}
        activity.logActivity('delete', 'Görsel silindi', req.params.name);
        return res.json({ success: true });
    }
    res.status(404).json({ error: "Dosya bulunamadı" });
});

// 3b. Toplu Medya Silme (Tek istekte disk, önizleme, galeri seçimi, albümler ve yayın güncellemesi)
router.post('/api/images/bulk-delete', auth.requireAuth, (req, res) => {
    const rawList = req.body && req.body.fileNames;
    if (!Array.isArray(rawList) || rawList.length === 0) {
        return res.status(400).json({ success: false, error: 'Silinecek medya listesi boş veya geçersiz.' });
    }
    if (rawList.length > 500) {
        return res.status(400).json({ success: false, error: 'Tek seferde en fazla 500 medya silinebilir.' });
    }

    const uniqueNames = [...new Set(rawList)];
    const invalidNames = uniqueNames.filter(
        fn => typeof fn !== 'string' || !fn || path.basename(fn) !== fn || !media.isSupportedImage(fn)
    );
    if (invalidNames.length > 0) {
        return res.status(400).json({ success: false, error: 'Silme listesinde geçersiz dosya adı bulunuyor.' });
    }

    const deleted = [];
    const failed = [];
    let metadataChanged = false;

    for (const fileName of uniqueNames) {
        const filePath = path.join(cfg.IMAGES_DIR, fileName);
        if (!fs.existsSync(filePath)) {
            failed.push({ fileName, error: 'Dosya bulunamadı.' });
            continue;
        }
        try {
            fs.unlinkSync(filePath);
            const thumbPath = path.join(cfg.THUMBNAILS_DIR, fileName);
            const thumbJpg = path.join(cfg.THUMBNAILS_DIR, fileName + '.jpg');
            if (fs.existsSync(thumbPath)) {
                try { fs.unlinkSync(thumbPath); } catch (e) {}
            }
            if (fs.existsSync(thumbJpg)) {
                try { fs.unlinkSync(thumbJpg); } catch (e) {}
            }
            if (state.mediaMetadata[fileName]) {
                delete state.mediaMetadata[fileName];
                metadataChanged = true;
            }
            deleted.push(fileName);
        } catch (err) {
            failed.push({ fileName, error: err && err.message ? err.message : 'Dosya silinemedi.' });
        }
    }

    if (deleted.length === 0) {
        return res.status(404).json({
            success: false,
            deleted: [],
            deletedCount: 0,
            failed,
            error: 'Silinecek dosya bulunamadı.'
        });
    }

    if (metadataChanged) {
        try { media.saveMediaMetadata(); } catch (e) {}
    }

    const deletedSet = new Set(deleted);
    let selectionChanged = false;
    for (const fn of deleted) {
        if (state.selectedImageFiles.has(fn)) {
            selectionChanged = true;
            break;
        }
    }
    if (selectionChanged) {
        try {
            playlist.saveSelectedImages([...state.selectedImageFiles].filter(fn => !deletedSet.has(fn)));
        } catch (e) {
            console.error('[!] Toplu silme sonrası seçim kaydedilemedi:', e.message);
        }
    }

    let albumsNotified = false;
    try {
        const album = require('../services/album');
        albumsNotified = Boolean(album.removeManyMediaFromAllAlbums(deleted));
    } catch (e) {}

    if (!albumsNotified) {
        const activeList = playlist.getActiveSelectedImages();
        if (activeList.length === 0) {
            broadcast.clearCurrentBroadcast();
        } else if (state.lastBroadcast.fileName && deletedSet.has(state.lastBroadcast.fileName)) {
            state.currentImageIndex = 1 % activeList.length;
            if (!state.isPlaybackPaused && !state.isImagePinned) {
                slideshow.broadcastImage(activeList[0]);
            } else {
                state.lastBroadcast = { fileName: activeList[0], time: Date.now() };
                broadcast.broadcastStreamStatus({ currentImage: activeList[0] });
            }
        }
        broadcast.broadcastDashboardUpdate();
    }

    activity.logActivity(
        'delete',
        deleted.length === 1 ? 'Görsel silindi' : 'Toplu görsel silindi',
        deleted.length === 1 ? deleted[0] : `${deleted.length} medya silindi`
    );

    return res.json({
        success: true,
        deleted,
        deletedCount: deleted.length,
        failed
    });
});

// 4. Web Panelinden Manuel Tetikleme (Seçilen Resmi Anında Ekrana Bas)
router.post('/api/broadcast/:name', auth.requireAuth, (req, res) => {
    if (!state.selectedImageFiles.has(req.params.name)) {
        return res.status(400).json({ success: false, error: 'Yalnızca seçili görseller yayınlanabilir.' });
    }
    slideshow.broadcastImage(req.params.name);
    slideshow.restartSlideshowTimer();
    activity.logActivity('stream', 'Görsel anlık olarak yayınlandı', req.params.name);
    res.json({ success: true });
});

module.exports = router;
