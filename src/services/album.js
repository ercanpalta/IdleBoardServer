const fs = require('fs');
const path = require('path');
const cfg = require('../config');
const media = require('./media');
const activity = require('./activity');

let cachedAlbums = null;
let rotationCheckTimer = null;
let isRefreshingRotations = false;
let isNotifying = false;

function getTodayDateString() {
    const d = new Date();
    const year = d.getFullYear();
    const month = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
}

function loadAlbums() {
    if (!fs.existsSync(cfg.ALBUMS_FILE)) {
        cachedAlbums = [];
        saveAlbums(cachedAlbums);
        return cachedAlbums;
    }

    try {
        const raw = fs.readFileSync(cfg.ALBUMS_FILE, 'utf8');
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) {
            cachedAlbums = parsed;
        } else {
            console.error('[!] Albüm verisi geçersiz formatta; boş liste oluşturuluyor.');
            cachedAlbums = [];
        }
    } catch (e) {
        console.error('[!] Albüm verisi okunamadı:', e.message);
        cachedAlbums = [];
    }

    // Disk üzerindeki geçerli medya dosyaları ile senkronize et
    syncAlbumsWithDiskMedia();
    normalizeLegacyAlbums();
    return cachedAlbums;
}

function normalizeLegacyAlbums() {
    if (!Array.isArray(cachedAlbums) || cachedAlbums.length === 0) return;
    let albumsChanged = false;
    const legacySelectedToPromote = [];

    for (const album of cachedAlbums) {
        if (!album || typeof album !== 'object') continue;
        if (!album.schedule || typeof album.schedule !== 'object') {
            album.schedule = {
                mode: 'all',
                dailyCount: 1,
                rotationOrder: 'sequential',
                lastRotationDate: null,
                sequentialIndex: 0,
                activeRotationFiles: []
            };
            albumsChanged = true;
        }

        const isDailyMode = album.schedule.mode === 'daily_rotation';
        if (isDailyMode && album.isActive === false) {
            // Eski sistemde yayını kapalı olan günlük rotasyon albümü yeni sistemde rotasyon kapalı olarak başlar
            album.schedule.mode = 'all';
            album.isActive = false;
            albumsChanged = true;
        } else if (isDailyMode && album.isActive !== true) {
            album.isActive = true;
            albumsChanged = true;
        } else if (!isDailyMode && album.isActive === true) {
            // Eski sistemde yayında olan manuel albümlerin seçimleri ana seçim listesine aktarılır
            const mediaList = Array.isArray(album.mediaFiles) ? album.mediaFiles : [];
            const mediaSet = new Set(mediaList);
            const selectedToKeep = Array.isArray(album.selectedMediaFiles)
                ? album.selectedMediaFiles.filter(f => mediaSet.has(f))
                : mediaList;
            legacySelectedToPromote.push(...selectedToKeep);
            album.isActive = false;
            albumsChanged = true;
        }
    }

    if (legacySelectedToPromote.length > 0) {
        try {
            const state = require('../state');
            const playlist = require('./playlist');
            let selectionChanged = false;
            const nextSelected = new Set(state.selectedImageFiles || []);
            for (const f of legacySelectedToPromote) {
                if (!nextSelected.has(f)) {
                    nextSelected.add(f);
                    selectionChanged = true;
                }
            }
            if (selectionChanged) {
                playlist.saveSelectedImages([...nextSelected]);
            }
        } catch (err) {
            console.error('[!] Eski albüm seçimleri aktarılamadı:', err.message);
        }
    }

    if (albumsChanged) {
        saveAlbums(cachedAlbums);
    }
}

function syncStandaloneSelectionForAlbum(albumMediaFiles, selectedFiles) {
    const mediaList = Array.isArray(albumMediaFiles) ? albumMediaFiles : [];
    const mediaSet = new Set(mediaList);
    const selectedSet = new Set((Array.isArray(selectedFiles) ? selectedFiles : []).filter(f => mediaSet.has(f)));
    try {
        const state = require('../state');
        const playlist = require('./playlist');
        const current = new Set(state.selectedImageFiles || []);
        let changed = false;

        for (const f of mediaList) {
            if (selectedSet.has(f)) {
                if (!current.has(f)) {
                    current.add(f);
                    changed = true;
                }
            } else if (current.has(f)) {
                current.delete(f);
                changed = true;
            }
        }

        if (changed) {
            playlist.saveSelectedImages([...current]);
        }
        return changed;
    } catch (err) {
        console.error('[!] Albüm seçimi galeriye yansıtılamadı:', err.message);
        return false;
    }
}

function saveAlbums(albums) {
    cachedAlbums = albums;
    const payload = JSON.stringify(albums, null, 2);
    const tempFile = `${cfg.ALBUMS_FILE}.${process.pid}.tmp`;
    fs.writeFileSync(tempFile, payload, { mode: 0o600 });
    try {
        fs.renameSync(tempFile, cfg.ALBUMS_FILE);
    } catch (err) {
        if (err && (err.code === 'EPERM' || err.code === 'EBUSY' || err.code === 'EACCES')) {
            fs.writeFileSync(cfg.ALBUMS_FILE, payload, { mode: 0o600 });
            try { fs.unlinkSync(tempFile); } catch (e) {}
            return;
        }
        try { fs.unlinkSync(tempFile); } catch (e) {}
        throw err;
    }
}

function clearStandaloneSelectionForFiles(fileNames) {
    const removeSet = new Set(Array.isArray(fileNames) ? fileNames : []);
    if (removeSet.size === 0) return false;
    try {
        const state = require('../state');
        const playlist = require('./playlist');
        if (!state.selectedImageFiles || state.selectedImageFiles.size === 0) return false;
        let changed = false;
        const nextSelected = [];
        for (const file of state.selectedImageFiles) {
            if (removeSet.has(file)) {
                changed = true;
            } else {
                nextSelected.push(file);
            }
        }
        if (changed) {
            playlist.saveSelectedImages(nextSelected);
        }
        return changed;
    } catch (err) {
        console.error('[!] Günlük rotasyon seçim sıfırlama hatası:', err.message);
        return false;
    }
}

function getDailyRotationLockedFiles() {
    if (!cachedAlbums) loadAlbums();
    const locked = {};
    for (const album of cachedAlbums) {
        if (album.schedule && album.schedule.mode === 'daily_rotation') {
            const files = Array.isArray(album.mediaFiles) ? album.mediaFiles : [];
            for (const f of files) {
                if (typeof f === 'string' && !locked[f]) {
                    locked[f] = { albumId: album.id, albumName: album.name };
                }
            }
        }
    }
    return locked;
}

function getMediaAlbumMap(excludeAlbumId = null) {
    if (!cachedAlbums) loadAlbums();
    const map = {};
    for (const album of cachedAlbums) {
        if (excludeAlbumId && album.id === excludeAlbumId) continue;
        const files = Array.isArray(album.mediaFiles) ? album.mediaFiles : [];
        for (const f of files) {
            if (typeof f === 'string' && !map[f]) {
                map[f] = { albumId: album.id, albumName: album.name };
            }
        }
    }
    return map;
}

function assertMediaNotInOtherAlbums(fileNames, excludeAlbumId = null) {
    if (!Array.isArray(fileNames) || fileNames.length === 0) return;
    const ownerMap = getMediaAlbumMap(excludeAlbumId);
    for (const fileName of fileNames) {
        const owner = ownerMap[fileName];
        if (owner) {
            throw new Error(`"${fileName}" medyası zaten "${owner.albumName}" albümüne dahil edilmiştir. Bir medya aynı anda birden fazla albüme eklenemez.`);
        }
    }
}

function notifyPlaylistChanged() {
    if (isNotifying) return;
    isNotifying = true;
    try {
        const playlist = require('./playlist');
        const broadcast = require('./broadcast');
        const slideshow = require('./slideshow');
        const state = require('../state');

        const activeList = playlist.getActiveSelectedImages();
        playlist.broadcastActiveImages();

        if (activeList.length === 0) {
            broadcast.clearCurrentBroadcast();
        } else if (!state.lastBroadcast.fileName || !activeList.includes(state.lastBroadcast.fileName)) {
            state.currentImageIndex = 1 % activeList.length;
            if (!state.isPlaybackPaused && !state.isImagePinned) {
                slideshow.broadcastImage(activeList[0]);
            } else {
                state.lastBroadcast = { fileName: activeList[0], time: Date.now() };
                broadcast.broadcastStreamStatus({ currentImage: activeList[0] });
            }
        } else {
            slideshow.restartSlideshowTimer();
            broadcast.broadcastStreamStatus({ currentImage: state.lastBroadcast.fileName });
        }

        broadcast.broadcastDashboardUpdate();
    } catch (err) {
        console.error('[!] Albüm değişikliği bildiriminde hata:', err.message);
    } finally {
        isNotifying = false;
    }
}

function syncAlbumsWithDiskMedia() {
    if (!Array.isArray(cachedAlbums) || cachedAlbums.length === 0) return;
    let availableFiles;
    try {
        availableFiles = new Set(media.listImageFiles(fs.readdirSync(cfg.IMAGES_DIR)));
    } catch (e) {
        return;
    }

    let changed = false;
    for (const album of cachedAlbums) {
        if (!Array.isArray(album.mediaFiles)) {
            album.mediaFiles = [];
            changed = true;
        }
        const filtered = album.mediaFiles.filter(f => availableFiles.has(f));
        if (filtered.length !== album.mediaFiles.length) {
            album.mediaFiles = filtered;
            changed = true;
        }
        if (album.schedule && Array.isArray(album.schedule.activeRotationFiles)) {
            const rotFiltered = album.schedule.activeRotationFiles.filter(f => availableFiles.has(f));
            if (rotFiltered.length !== album.schedule.activeRotationFiles.length) {
                album.schedule.activeRotationFiles = rotFiltered;
                changed = true;
            }
        }
        if (Array.isArray(album.selectedMediaFiles)) {
            const mediaSet = new Set(album.mediaFiles);
            const selFiltered = album.selectedMediaFiles.filter(f => availableFiles.has(f) && mediaSet.has(f));
            if (selFiltered.length !== album.selectedMediaFiles.length) {
                album.selectedMediaFiles = selFiltered;
                changed = true;
            }
        }
    }
    if (changed) {
        saveAlbums(cachedAlbums);
    }
}

function computeDailyRotation(album, todayDate, forceRefresh = false) {
    if (!album.schedule || album.schedule.mode !== 'daily_rotation') {
        return false;
    }

    const mediaList = Array.isArray(album.mediaFiles) ? album.mediaFiles : [];
    if (mediaList.length === 0) {
        const wasEmpty = Array.isArray(album.schedule.activeRotationFiles) && album.schedule.activeRotationFiles.length === 0 && album.schedule.lastRotationDate === todayDate;
        if (wasEmpty && !forceRefresh) {
            return false;
        }
        album.schedule.activeRotationFiles = [];
        album.schedule.lastRotationDate = todayDate;
        return !wasEmpty;
    }

    const isNewDay = album.schedule.lastRotationDate !== todayDate;
    const hasEmptyActive = !Array.isArray(album.schedule.activeRotationFiles) || album.schedule.activeRotationFiles.length === 0;
    const needsRefresh = forceRefresh || isNewDay || hasEmptyActive;

    if (!needsRefresh) {
        return false;
    }

    const count = Math.min(Math.max(1, parseInt(album.schedule.dailyCount, 10) || 1), mediaList.length);

    if (album.schedule.rotationOrder === 'random') {
        const copy = [...mediaList];
        for (let i = copy.length - 1; i > 0; i--) {
            const j = Math.floor(Math.random() * (i + 1));
            [copy[i], copy[j]] = [copy[j], copy[i]];
        }
        album.schedule.activeRotationFiles = copy.slice(0, count);
    } else {
        // 'sequential'
        let startIdx = parseInt(album.schedule.sequentialIndex, 10);
        if (isNaN(startIdx) || startIdx < 0) startIdx = 0;
        startIdx = startIdx % mediaList.length;

        const picked = [];
        for (let i = 0; i < count; i++) {
            picked.push(mediaList[(startIdx + i) % mediaList.length]);
        }
        album.schedule.activeRotationFiles = picked;
        album.schedule.sequentialIndex = (startIdx + count) % mediaList.length;
    }

    album.schedule.lastRotationDate = todayDate;
    album.updatedAt = new Date().toISOString();
    return true;
}

function checkAndRefreshDailyRotations() {
    if (isRefreshingRotations) return;
    isRefreshingRotations = true;
    try {
        if (!cachedAlbums) loadAlbums();
        const today = getTodayDateString();
        let anyChanged = false;

        for (const album of cachedAlbums) {
            if (album.schedule && album.schedule.mode === 'daily_rotation') {
                const changed = computeDailyRotation(album, today);
                if (changed) anyChanged = true;
            }
        }

        if (anyChanged) {
            saveAlbums(cachedAlbums);
            notifyPlaylistChanged();
        }
    } finally {
        isRefreshingRotations = false;
    }
}

function startAlbumScheduler() {
    if (rotationCheckTimer) {
        clearInterval(rotationCheckTimer);
        rotationCheckTimer = null;
    }
    // Başlangıçta kontrol et
    checkAndRefreshDailyRotations();
    // Her 60 saniyede bir gün değişimini kontrol et
    rotationCheckTimer = setInterval(() => {
        checkAndRefreshDailyRotations();
    }, 60000);
    if (rotationCheckTimer && typeof rotationCheckTimer.unref === 'function') {
        rotationCheckTimer.unref();
    }
}

function getAlbums() {
    if (!cachedAlbums) loadAlbums();
    checkAndRefreshDailyRotations();
    return cachedAlbums.map(album => enrichAlbumStats(album));
}

function enrichAlbumStats(album) {
    const mediaFiles = Array.isArray(album.mediaFiles) ? album.mediaFiles : [];
    const mediaSet = new Set(mediaFiles);
    const totalMedia = mediaFiles.length;
    const isDailyRotation = Boolean(album.schedule && album.schedule.mode === 'daily_rotation');
    let activeMediaCount = 0;
    let effectiveSelectedMediaFiles = [];

    if (isDailyRotation) {
        const activeRot = Array.isArray(album.schedule.activeRotationFiles)
            ? album.schedule.activeRotationFiles.filter(f => mediaSet.has(f))
            : [];
        activeMediaCount = activeRot.length;
        effectiveSelectedMediaFiles = [];
    } else {
        try {
            const state = require('../state');
            effectiveSelectedMediaFiles = mediaFiles.filter(f => state.selectedImageFiles && state.selectedImageFiles.has(f));
        } catch (e) {
            effectiveSelectedMediaFiles = [];
        }
        activeMediaCount = effectiveSelectedMediaFiles.length;
    }

    const coverImage = mediaFiles.length > 0 ? mediaFiles[0] : null;
    const coverImages = mediaFiles.slice(0, 4);
    return {
        ...album,
        isActive: isDailyRotation,
        isDailyRotation,
        selectedMediaFiles: effectiveSelectedMediaFiles,
        totalMedia,
        activeMediaCount,
        coverImage,
        coverImages
    };
}

function getDailyRotationAlbums() {
    if (!cachedAlbums) loadAlbums();
    checkAndRefreshDailyRotations();
    return cachedAlbums
        .filter(album => album && album.schedule && album.schedule.mode === 'daily_rotation')
        .map(album => {
            const stats = enrichAlbumStats(album);
            return {
                id: stats.id,
                name: stats.name,
                coverImage: stats.coverImage,
                coverImages: stats.coverImages,
                totalMedia: stats.totalMedia,
                activeMediaCount: stats.activeMediaCount,
                dailyCount: (stats.schedule && stats.schedule.dailyCount) || 1,
                rotationOrder: (stats.schedule && stats.schedule.rotationOrder) || 'sequential',
                activeRotationFiles: (stats.schedule && Array.isArray(stats.schedule.activeRotationFiles))
                    ? [...stats.schedule.activeRotationFiles]
                    : []
            };
        });
}

function getAlbum(id) {
    if (!cachedAlbums) loadAlbums();
    checkAndRefreshDailyRotations();
    const album = cachedAlbums.find(a => a.id === id);
    if (!album) return null;
    return enrichAlbumStats(album);
}

function createAlbum(data) {
    if (!cachedAlbums) loadAlbums();

    const name = typeof data.name === 'string' ? data.name.trim() : '';
    if (!name || name.length > 100) {
        throw new Error('Albüm adı 1 ile 100 karakter arasında olmalıdır.');
    }

    const description = typeof data.description === 'string' ? data.description.trim().slice(0, 500) : '';
    const rawFiles = Array.isArray(data.mediaFiles) ? data.mediaFiles : [];
    
    // Yalnızca geçerli disk dosyalarını al
    let availableFiles = new Set();
    try {
        availableFiles = new Set(media.listImageFiles(fs.readdirSync(cfg.IMAGES_DIR)));
    } catch (e) {}

    const mediaFiles = [...new Set(rawFiles.filter(f => typeof f === 'string' && availableFiles.has(f)))];
    assertMediaNotInOtherAlbums(mediaFiles, null);

    const scheduleData = data.schedule || {};
    const mode = scheduleData.mode === 'daily_rotation' ? 'daily_rotation' : 'all';
    const isActive = mode === 'daily_rotation';
    const dailyCount = Math.max(1, parseInt(scheduleData.dailyCount, 10) || 1);
    const rotationOrder = scheduleData.rotationOrder === 'random' ? 'random' : 'sequential';

    const id = `alb_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;
    const nowIso = new Date().toISOString();

    const newAlbum = {
        id,
        name,
        description,
        mediaFiles,
        selectedMediaFiles: mode === 'daily_rotation'
            ? []
            : (Array.isArray(data.selectedMediaFiles)
                ? [...new Set(data.selectedMediaFiles.filter(f => typeof f === 'string' && mediaFiles.includes(f)))]
                : []),
        isActive,
        schedule: {
            mode,
            dailyCount,
            rotationOrder,
            lastRotationDate: null,
            sequentialIndex: 0,
            activeRotationFiles: []
        },
        createdAt: nowIso,
        updatedAt: nowIso
    };

    if (newAlbum.schedule.mode === 'daily_rotation') {
        clearStandaloneSelectionForFiles(newAlbum.mediaFiles);
        computeDailyRotation(newAlbum, getTodayDateString(), true);
    } else if (Array.isArray(data.selectedMediaFiles)) {
        syncStandaloneSelectionForAlbum(newAlbum.mediaFiles, newAlbum.selectedMediaFiles);
    }

    cachedAlbums.push(newAlbum);
    saveAlbums(cachedAlbums);
    activity.logActivity('album', 'Yeni albüm oluşturuldu', `"${name}" (${mediaFiles.length} medya)`);
    notifyPlaylistChanged();

    return enrichAlbumStats(newAlbum);
}

function updateAlbum(id, data) {
    if (!cachedAlbums) loadAlbums();
    const index = cachedAlbums.findIndex(a => a.id === id);
    if (index === -1) return null;

    const current = cachedAlbums[index];
    const wasDaily = Boolean(current.schedule && current.schedule.mode === 'daily_rotation');
    const prevDailyCount = (current.schedule && current.schedule.dailyCount) || 1;
    const prevRotationOrder = (current.schedule && current.schedule.rotationOrder) || 'sequential';
    let mediaFilesChanged = false;

    if (data.name !== undefined) {
        const name = typeof data.name === 'string' ? data.name.trim() : '';
        if (!name || name.length > 100) {
            throw new Error('Albüm adı 1 ile 100 karakter arasında olmalıdır.');
        }
        current.name = name;
    }

    if (data.description !== undefined) {
        current.description = typeof data.description === 'string' ? data.description.trim().slice(0, 500) : '';
    }

    if (data.mediaFiles !== undefined) {
        let availableFiles = new Set();
        try {
            availableFiles = new Set(media.listImageFiles(fs.readdirSync(cfg.IMAGES_DIR)));
        } catch (e) {}
        const rawFiles = Array.isArray(data.mediaFiles) ? data.mediaFiles : [];
        const nextMediaFiles = [...new Set(rawFiles.filter(f => typeof f === 'string' && availableFiles.has(f)))];
        assertMediaNotInOtherAlbums(nextMediaFiles, id);
        mediaFilesChanged = nextMediaFiles.length !== (current.mediaFiles || []).length
            || nextMediaFiles.some((f, i) => f !== current.mediaFiles[i]);
        current.mediaFiles = nextMediaFiles;
        const mediaSet = new Set(current.mediaFiles);
        if (Array.isArray(current.selectedMediaFiles)) {
            current.selectedMediaFiles = current.selectedMediaFiles.filter(f => mediaSet.has(f));
        }
        if (current.schedule && Array.isArray(current.schedule.activeRotationFiles)) {
            current.schedule.activeRotationFiles = current.schedule.activeRotationFiles.filter(f => mediaSet.has(f));
        }
    }

    if (data.schedule !== undefined && typeof data.schedule === 'object' && data.schedule !== null) {
        const sched = data.schedule;
        if (sched.mode !== undefined) {
            current.schedule.mode = sched.mode === 'daily_rotation' ? 'daily_rotation' : 'all';
        }
        if (sched.dailyCount !== undefined) {
            current.schedule.dailyCount = Math.max(1, parseInt(sched.dailyCount, 10) || 1);
        }
        if (sched.rotationOrder !== undefined) {
            current.schedule.rotationOrder = sched.rotationOrder === 'random' ? 'random' : 'sequential';
        }
    }

    current.updatedAt = new Date().toISOString();

    const isDailyNow = Boolean(current.schedule && current.schedule.mode === 'daily_rotation');
    current.isActive = isDailyNow;

    if (isDailyNow) {
        // Günlük rotasyon açıldığında manuel seçimler temizlenir; rotasyon kaldığı yerden devam eder
        current.selectedMediaFiles = [];
        clearStandaloneSelectionForFiles(current.mediaFiles);
        const settingsChanged = prevDailyCount !== current.schedule.dailyCount
            || prevRotationOrder !== current.schedule.rotationOrder;
        const desiredCount = Math.min(current.schedule.dailyCount, current.mediaFiles.length);
        const activeCount = Array.isArray(current.schedule.activeRotationFiles)
            ? current.schedule.activeRotationFiles.length
            : 0;
        const shouldForce = settingsChanged || (mediaFilesChanged && desiredCount > 0 && activeCount < desiredCount);
        computeDailyRotation(current, getTodayDateString(), shouldForce);
    } else if (data.selectedMediaFiles !== undefined) {
        const mediaSet = new Set(Array.isArray(current.mediaFiles) ? current.mediaFiles : []);
        const rawSelected = Array.isArray(data.selectedMediaFiles) ? data.selectedMediaFiles : [];
        current.selectedMediaFiles = [...new Set(rawSelected.filter(f => typeof f === 'string' && mediaSet.has(f)))];
        syncStandaloneSelectionForAlbum(current.mediaFiles, current.selectedMediaFiles);
    }

    saveAlbums(cachedAlbums);
    activity.logActivity('album', 'Albüm güncellendi', `"${current.name}"`);
    notifyPlaylistChanged();

    return enrichAlbumStats(current);
}

function deleteAlbum(id) {
    if (!cachedAlbums) loadAlbums();
    const index = cachedAlbums.findIndex(a => a.id === id);
    if (index === -1) return false;

    const deleted = cachedAlbums.splice(index, 1)[0];
    saveAlbums(cachedAlbums);
    activity.logActivity('album', 'Albüm silindi', `"${deleted.name}"`);
    notifyPlaylistChanged();

    return true;
}

function toggleAlbumDailyRotation(id) {
    if (!cachedAlbums) loadAlbums();
    const album = cachedAlbums.find(a => a.id === id);
    if (!album) return null;

    const currentlyDaily = Boolean(album.schedule && album.schedule.mode === 'daily_rotation');
    const nextDaily = !currentlyDaily;
    album.schedule.mode = nextDaily ? 'daily_rotation' : 'all';
    album.isActive = nextDaily;
    album.updatedAt = new Date().toISOString();

    if (nextDaily) {
        album.selectedMediaFiles = [];
        clearStandaloneSelectionForFiles(album.mediaFiles);
        computeDailyRotation(album, getTodayDateString(), false);
    }

    saveAlbums(cachedAlbums);
    activity.logActivity('album', `Günlük rotasyon ${nextDaily ? 'açıldı' : 'kapatıldı'}`, `"${album.name}"`);
    notifyPlaylistChanged();

    return enrichAlbumStats(album);
}

function toggleAlbumActive(id) {
    return toggleAlbumDailyRotation(id);
}

function addMediaToAlbum(id, newFiles) {
    if (!cachedAlbums) loadAlbums();
    const album = cachedAlbums.find(a => a.id === id);
    if (!album) return null;

    let availableFiles = new Set();
    try {
        availableFiles = new Set(media.listImageFiles(fs.readdirSync(cfg.IMAGES_DIR)));
    } catch (e) {}

    const fileList = Array.isArray(newFiles) ? newFiles : [newFiles];
    const validCandidates = fileList.filter(f => typeof f === 'string' && availableFiles.has(f));
    assertMediaNotInOtherAlbums(validCandidates, id);
    const existing = new Set(album.mediaFiles || []);
    let addedCount = 0;

    for (const f of validCandidates) {
        if (!existing.has(f)) {
            album.mediaFiles.push(f);
            existing.add(f);
            addedCount++;
        }
    }

    if (addedCount > 0) {
        album.updatedAt = new Date().toISOString();
        if (album.schedule && album.schedule.mode === 'daily_rotation') {
            album.selectedMediaFiles = [];
            clearStandaloneSelectionForFiles(validCandidates);
            const desiredCount = Math.min(album.schedule.dailyCount || 1, album.mediaFiles.length);
            const curActiveCount = Array.isArray(album.schedule.activeRotationFiles) ? album.schedule.activeRotationFiles.length : 0;
            if (curActiveCount < desiredCount) {
                computeDailyRotation(album, getTodayDateString(), true);
            }
        }
        saveAlbums(cachedAlbums);
        activity.logActivity('album', 'Albüme medya eklendi', `"${album.name}" (+${addedCount} medya)`);
        notifyPlaylistChanged();
    }

    return enrichAlbumStats(album);
}

function removeMediaFromAlbum(id, fileName) {
    if (!cachedAlbums) loadAlbums();
    const album = cachedAlbums.find(a => a.id === id);
    if (!album) return null;

    const before = album.mediaFiles.length;
    album.mediaFiles = (album.mediaFiles || []).filter(f => f !== fileName);

    let wasInRotation = false;
    if (album.schedule && Array.isArray(album.schedule.activeRotationFiles)) {
        const beforeRot = album.schedule.activeRotationFiles.length;
        album.schedule.activeRotationFiles = album.schedule.activeRotationFiles.filter(f => f !== fileName);
        wasInRotation = album.schedule.activeRotationFiles.length !== beforeRot;
    }
    if (Array.isArray(album.selectedMediaFiles)) {
        album.selectedMediaFiles = album.selectedMediaFiles.filter(f => f !== fileName);
    }

    if (album.mediaFiles.length !== before) {
        album.updatedAt = new Date().toISOString();
        if (album.schedule && album.schedule.mode === 'daily_rotation' && wasInRotation) {
            computeDailyRotation(album, getTodayDateString(), true);
        }
        saveAlbums(cachedAlbums);
        activity.logActivity('album', 'Albümden medya çıkarıldı', `"${album.name}" (${fileName})`);
        notifyPlaylistChanged();
    }

    return enrichAlbumStats(album);
}

function removeManyMediaFromAllAlbums(fileNames) {
    if (!cachedAlbums) loadAlbums();
    const removeSet = new Set(Array.isArray(fileNames) ? fileNames : []);
    if (removeSet.size === 0) return false;

    let changed = false;
    const today = getTodayDateString();

    for (const album of cachedAlbums) {
        if (Array.isArray(album.mediaFiles) && album.mediaFiles.some(f => removeSet.has(f))) {
            album.mediaFiles = album.mediaFiles.filter(f => !removeSet.has(f));
            let rotationAffected = false;
            if (album.schedule && Array.isArray(album.schedule.activeRotationFiles)) {
                const beforeRot = album.schedule.activeRotationFiles.length;
                album.schedule.activeRotationFiles = album.schedule.activeRotationFiles.filter(f => !removeSet.has(f));
                rotationAffected = album.schedule.activeRotationFiles.length !== beforeRot;
            }
            if (Array.isArray(album.selectedMediaFiles)) {
                album.selectedMediaFiles = album.selectedMediaFiles.filter(f => !removeSet.has(f));
            }
            if (album.schedule && album.schedule.mode === 'daily_rotation' && rotationAffected) {
                computeDailyRotation(album, today, true);
            }
            album.updatedAt = new Date().toISOString();
            changed = true;
        }
    }

    if (changed) {
        saveAlbums(cachedAlbums);
        notifyPlaylistChanged();
    }
    return changed;
}

function removeMediaFromAllAlbums(fileName) {
    return removeManyMediaFromAllAlbums([fileName]);
}

function getActiveAlbumMediaFiles() {
    if (!cachedAlbums) loadAlbums();

    let availableFiles = null;
    try {
        availableFiles = new Set(media.listImageFiles(fs.readdirSync(cfg.IMAGES_DIR)));
    } catch (e) {
        return [];
    }

    const activeList = [];
    const activeSet = new Set();

    for (const album of cachedAlbums) {
        if (!album.schedule || album.schedule.mode !== 'daily_rotation') continue;

        const mediaSet = new Set(Array.isArray(album.mediaFiles) ? album.mediaFiles : []);
        const filesToInclude = Array.isArray(album.schedule.activeRotationFiles)
            ? album.schedule.activeRotationFiles.filter(f => mediaSet.has(f))
            : [];

        for (const file of filesToInclude) {
            if (typeof file === 'string' && availableFiles.has(file) && !activeSet.has(file)) {
                activeList.push(file);
                activeSet.add(file);
            }
        }
    }

    return activeList;
}

function deselectMediaFromActiveAlbums() {
    // Manuel albüm seçimleri artık doğrudan state.selectedImageFiles üzerinden yönetilir;
    // günlük rotasyon albümleri manuel galeri seçiminden etkilenmez.
    return false;
}

module.exports = {
    addMediaToAlbum,
    checkAndRefreshDailyRotations,
    computeDailyRotation,
    createAlbum,
    deleteAlbum,
    deselectMediaFromActiveAlbums,
    getActiveAlbumMediaFiles,
    getAlbum,
    getAlbums,
    getDailyRotationAlbums,
    getDailyRotationLockedFiles,
    getMediaAlbumMap,
    getTodayDateString,
    loadAlbums,
    removeManyMediaFromAllAlbums,
    removeMediaFromAlbum,
    removeMediaFromAllAlbums,
    saveAlbums,
    startAlbumScheduler,
    toggleAlbumActive,
    toggleAlbumDailyRotation,
    updateAlbum,
};
