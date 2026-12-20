const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const http = require('http');
const express = require('express');
const cfg = require('../src/config');
const auth = require('../src/services/auth');
const state = require('../src/state');
const albumService = require('../src/services/album');
const playlist = require('../src/services/playlist');
const albumRouter = require('../src/routes/album');

test('Album Service: Günlük rotasyon sıralı (sequential) mantığı gün geçişlerinde doğru ilerler', (t) => {
    const album = {
        id: 'test_seq_album',
        name: 'İSG Duyuruları',
        mediaFiles: ['m1.jpg', 'm2.jpg', 'm3.jpg', 'm4.jpg'],
        isActive: true,
        schedule: {
            mode: 'daily_rotation',
            dailyCount: 2,
            rotationOrder: 'sequential',
            lastRotationDate: null,
            sequentialIndex: 0,
            activeRotationFiles: []
        }
    };

    // 1. Gün: İlk 2 medya seçilmeli (m1, m2), sequentialIndex 2 olmalı
    const changed1 = albumService.computeDailyRotation(album, '2026-11-01');
    assert.strictEqual(changed1, true);
    assert.deepStrictEqual(album.schedule.activeRotationFiles, ['m1.jpg', 'm2.jpg']);
    assert.strictEqual(album.schedule.sequentialIndex, 2);
    assert.strictEqual(album.schedule.lastRotationDate, '2026-11-01');

    // Aynı gün tekrar çağrıldığında değişiklik olmamalı
    const changedSameDay = albumService.computeDailyRotation(album, '2026-11-01');
    assert.strictEqual(changedSameDay, false);
    assert.deepStrictEqual(album.schedule.activeRotationFiles, ['m1.jpg', 'm2.jpg']);

    // 2. Gün: Sonraki 2 medya seçilmeli (m3, m4), sequentialIndex başa sarmalı (0)
    const changed2 = albumService.computeDailyRotation(album, '2026-11-02');
    assert.strictEqual(changed2, true);
    assert.deepStrictEqual(album.schedule.activeRotationFiles, ['m3.jpg', 'm4.jpg']);
    assert.strictEqual(album.schedule.sequentialIndex, 0);

    // 3. Gün: Başa dönüp tekrar (m1, m2) seçilmeli
    const changed3 = albumService.computeDailyRotation(album, '2026-11-03');
    assert.strictEqual(changed3, true);
    assert.deepStrictEqual(album.schedule.activeRotationFiles, ['m1.jpg', 'm2.jpg']);
    assert.strictEqual(album.schedule.sequentialIndex, 2);
});

test('Album Service: Günlük rotasyon rastgele (random) modda belirtilen adette benzersiz medya seçer', (t) => {
    const album = {
        id: 'test_rand_album',
        name: 'Rastgele Duyurular',
        mediaFiles: ['r1.jpg', 'r2.jpg', 'r3.jpg', 'r4.jpg', 'r5.jpg'],
        isActive: true,
        schedule: {
            mode: 'daily_rotation',
            dailyCount: 3,
            rotationOrder: 'random',
            lastRotationDate: null,
            sequentialIndex: 0,
            activeRotationFiles: []
        }
    };

    const changed = albumService.computeDailyRotation(album, '2026-11-01');
    assert.strictEqual(changed, true);
    assert.strictEqual(album.schedule.activeRotationFiles.length, 3);
    // Seçilenlerin hepsi mediaFiles içinde olmalı ve benzersiz olmalı
    const uniqueSet = new Set(album.schedule.activeRotationFiles);
    assert.strictEqual(uniqueSet.size, 3);
    for (const file of album.schedule.activeRotationFiles) {
        assert.strictEqual(album.mediaFiles.includes(file), true);
    }
});

test('Album REST API: Tam CRUD döngüsü ve aktif/pasif durum geçişleri', async (t) => {
    const app = express();
    app.use(express.json());
    app.use(albumRouter);

    const server = http.createServer(app);
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const port = server.address().port;
    const baseUrl = `http://127.0.0.1:${port}`;

    const token = auth.registerToken();
    const headers = {
        'Content-Type': 'application/json',
        'x-admin-token': token
    };

    const initialAlbumsBackup = [...albumService.loadAlbums()];
    let createdAlbumId = null;

    t.after(() => {
        auth.activeTokens.delete(token);
        if (createdAlbumId) {
            try { albumService.deleteAlbum(createdAlbumId); } catch (e) {}
        }
        albumService.saveAlbums(initialAlbumsBackup);
        if (state.slideshowTimer) {
            clearTimeout(state.slideshowTimer);
            state.slideshowTimer = null;
        }
        if (typeof server.closeAllConnections === 'function') {
            server.closeAllConnections();
        }
        server.close();
    });

    // 1. İsimsiz albüm oluşturma denemesi (400 beklenir)
    const resInvalid = await fetch(`${baseUrl}/api/albums`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ name: '' })
    });
    assert.strictEqual(resInvalid.status, 400);

    // 2. Geçerli albüm oluşturma
    const resCreate = await fetch(`${baseUrl}/api/albums`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
            name: 'Fabrika Güvenlik Kuralları',
            description: 'Günlük hatırlatmalar',
            mediaFiles: [],
            isActive: true,
            schedule: {
                mode: 'daily_rotation',
                dailyCount: 2,
                rotationOrder: 'sequential'
            }
        })
    });
    assert.strictEqual(resCreate.status, 201);
    const bodyCreate = await resCreate.json();
    assert.strictEqual(bodyCreate.success, true);
    assert.ok(bodyCreate.album.id);
    assert.strictEqual(bodyCreate.album.name, 'Fabrika Güvenlik Kuralları');
    createdAlbumId = bodyCreate.album.id;

    // 3. Tekil albüm detayı getirme
    const resGet = await fetch(`${baseUrl}/api/albums/${createdAlbumId}`, { headers });
    assert.strictEqual(resGet.status, 200);
    const bodyGet = await resGet.json();
    assert.strictEqual(bodyGet.album.name, 'Fabrika Güvenlik Kuralları');

    // 4. Albüm güncelleme
    const resUpdate = await fetch(`${baseUrl}/api/albums/${createdAlbumId}`, {
        method: 'PUT',
        headers,
        body: JSON.stringify({
            name: 'Güncellenmiş İSG Albümü',
            schedule: {
                mode: 'all'
            }
        })
    });
    assert.strictEqual(resUpdate.status, 200);
    const bodyUpdate = await resUpdate.json();
    assert.strictEqual(bodyUpdate.album.name, 'Güncellenmiş İSG Albümü');
    assert.strictEqual(bodyUpdate.album.schedule.mode, 'all');

    // 5. Albüm günlük rotasyon durumu değiştirme (toggle: all -> daily_rotation -> all)
    const resToggle = await fetch(`${baseUrl}/api/albums/${createdAlbumId}/toggle`, {
        method: 'POST',
        headers
    });
    assert.strictEqual(resToggle.status, 200);
    const bodyToggle = await resToggle.json();
    assert.strictEqual(bodyToggle.album.schedule.mode, 'daily_rotation');
    assert.strictEqual(bodyToggle.album.isDailyRotation, true);

    const resToggleOff = await fetch(`${baseUrl}/api/albums/${createdAlbumId}/toggle`, {
        method: 'POST',
        headers
    });
    assert.strictEqual(resToggleOff.status, 200);
    const bodyToggleOff = await resToggleOff.json();
    assert.strictEqual(bodyToggleOff.album.schedule.mode, 'all');
    assert.strictEqual(bodyToggleOff.album.isDailyRotation, false);

    // 6. Albümü silme
    const resDelete = await fetch(`${baseUrl}/api/albums/${createdAlbumId}`, {
        method: 'DELETE',
        headers
    });
    assert.strictEqual(resDelete.status, 200);
    const bodyDelete = await resDelete.json();
    assert.strictEqual(bodyDelete.success, true);

    // 7. Silinen albüm tekrar sorgulandığında 404 dönmeli
    const resGetAfterDelete = await fetch(`${baseUrl}/api/albums/${createdAlbumId}`, { headers });
    assert.strictEqual(resGetAfterDelete.status, 404);
    createdAlbumId = null;
});

test('Playlist Entegrasyonu: Ana akış seçimleri ile günlük rotasyon albümü medyaları birleştirilir', (t) => {
    // Disk üzerindeki ilk mevcut görseli alalım
    let realImages = [];
    try {
        realImages = fs.readdirSync(cfg.IMAGES_DIR).filter(f => !f.startsWith('.'));
    } catch (e) {}

    if (realImages.length < 2) {
        // En az 2 görsel yoksa sentetik test ortamı oluşturulamaz, atla
        return;
    }

    const imgA = realImages[0];
    const imgB = realImages[1];

    const currentAlbums = albumService.loadAlbums();
    const backupAlbums = [...currentAlbums];
    const backupSelection = new Set(state.selectedImageFiles);

    // Ana akışta yalnızca imgA seçili olsun
    state.selectedImageFiles = new Set([imgA]);
    albumService.saveAlbums([]);

    const created = albumService.createAlbum({
        name: 'Entegrasyon Test Albümü',
        mediaFiles: [imgB],
        schedule: {
            mode: 'daily_rotation',
            dailyCount: 1,
            rotationOrder: 'sequential'
        }
    });

    t.after(() => {
        try { albumService.deleteAlbum(created.id); } catch (e) {}
        albumService.saveAlbums(backupAlbums);
        state.selectedImageFiles = backupSelection;
        if (state.slideshowTimer) {
            clearTimeout(state.slideshowTimer);
            state.slideshowTimer = null;
        }
    });

    // getActiveSelectedImages çağrısı hem ana akıştaki imgA'yı hem günlük rotasyon albümündeki imgB'yi içermeli
    const combined = playlist.getActiveSelectedImages();
    assert.strictEqual(combined.includes(imgA), true, 'imgA ana akıştan dahil edilmeli');
    assert.strictEqual(combined.includes(imgB), true, 'imgB günlük rotasyon albümünden dahil edilmeli');

    // Günlük rotasyon kapatıldığında imgB listeden çıkmalı
    albumService.toggleAlbumDailyRotation(created.id);
    const withoutAlbum = playlist.getActiveSelectedImages();
    assert.strictEqual(withoutAlbum.includes(imgA), true);
    assert.strictEqual(withoutAlbum.includes(imgB), false);
});

test('Playlist Entegrasyonu: Günlük rotasyon kapatılıp açıldığında manuel seçimler temizlenir ve kaldığı yerden devam eder', (t) => {
    let realImages = [];
    try {
        realImages = fs.readdirSync(cfg.IMAGES_DIR).filter(f => /\.(jpg|jpeg|png|webp)$/i.test(f));
    } catch (e) {}

    if (realImages.length < 2) {
        return;
    }

    const imgA = realImages[0];
    const imgB = realImages[1];

    const backupSelection = new Set(state.selectedImageFiles);
    const backupLastBroadcast = { ...state.lastBroadcast };
    const backupAlbums = [...albumService.loadAlbums()];

    albumService.saveAlbums([]);
    playlist.saveSelectedImages([]);
    state.lastBroadcast = { fileName: null, time: null };

    const created = albumService.createAlbum({
        name: 'Günlük Canlı Test',
        mediaFiles: [imgA, imgB],
        schedule: {
            mode: 'all',
            dailyCount: 1,
            rotationOrder: 'sequential'
        }
    });

    t.after(() => {
        try { albumService.deleteAlbum(created.id); } catch (e) {}
        albumService.saveAlbums(backupAlbums);
        playlist.saveSelectedImages([...backupSelection]);
        state.lastBroadcast = backupLastBroadcast;
        if (state.slideshowTimer) {
            clearTimeout(state.slideshowTimer);
            state.slideshowTimer = null;
        }
    });

    // Rotasyon kapalıyken ve manuel seçim yokken aktif listede olmamalı
    assert.strictEqual(playlist.getActiveSelectedImages().length, 0);

    // Günlük rotasyon açıldığında canlı yayın listesine ve son yayına anında yansımalı
    const updated = albumService.updateAlbum(created.id, {
        schedule: { mode: 'daily_rotation', dailyCount: 1, rotationOrder: 'sequential' }
    });
    assert.strictEqual(updated.isDailyRotation, true);
    assert.strictEqual(updated.schedule.activeRotationFiles.length, 1);

    const activeList = playlist.getActiveSelectedImages();
    assert.deepStrictEqual(activeList, updated.schedule.activeRotationFiles);
    assert.strictEqual(state.lastBroadcast.fileName, updated.schedule.activeRotationFiles[0]);

    // Sadece albüm adı güncellendiğinde günün rotasyon seçimi değişmemeli
    const beforeRename = [...updated.schedule.activeRotationFiles];
    const renamed = albumService.updateAlbum(created.id, { name: 'Günlük Canlı Test Yeni Ad' });
    assert.deepStrictEqual(renamed.schedule.activeRotationFiles, beforeRename);

    // Günlük rotasyon kapatıldığında medyalar serbestçe manuel seçilebilmeli;
    // tekrar açıldığında manuel seçimler temizlenip kaldığı rotasyondan devam etmeli
    albumService.toggleAlbumDailyRotation(created.id);
    assert.strictEqual(playlist.getActiveSelectedImages().length, 0);

    const nonRotFile = beforeRename[0] === imgA ? imgB : imgA;
    albumService.updateAlbum(created.id, { selectedMediaFiles: [nonRotFile] });
    assert.deepStrictEqual(playlist.getActiveSelectedImages(), [nonRotFile]);
    assert.strictEqual(state.selectedImageFiles.has(nonRotFile), true);

    const reopenedDaily = albumService.toggleAlbumDailyRotation(created.id);
    assert.strictEqual(state.selectedImageFiles.has(nonRotFile), false);
    assert.deepStrictEqual(reopenedDaily.schedule.activeRotationFiles, beforeRename);
    assert.deepStrictEqual(playlist.getActiveSelectedImages(), beforeRename);
});

test('Normal Albüm Seçimi ve Galeri Senkronizasyonu: Rotasyon kapalıyken tek kaynak seçimi, açıkken dailyRotationAlbums döner', async (t) => {
    let realImages = [];
    try {
        realImages = fs.readdirSync(cfg.IMAGES_DIR).filter(f => /\.(jpg|jpeg|png|webp)$/i.test(f));
    } catch (e) {}

    if (realImages.length < 2) {
        return;
    }

    const imgA = realImages[0];
    const imgB = realImages[1];

    const backupSelection = new Set(state.selectedImageFiles);
    const backupLastBroadcast = { ...state.lastBroadcast };
    const backupAlbums = [...albumService.loadAlbums()];

    albumService.saveAlbums([]);
    playlist.saveSelectedImages([]);
    state.lastBroadcast = { fileName: null, time: null };

    const created = albumService.createAlbum({
        name: 'Normal Albüm Testi',
        mediaFiles: [imgA, imgB],
        selectedMediaFiles: [imgA],
        schedule: { mode: 'all', dailyCount: 1, rotationOrder: 'sequential' }
    });

    t.after(() => {
        try { albumService.deleteAlbum(created.id); } catch (e) {}
        albumService.saveAlbums(backupAlbums);
        playlist.saveSelectedImages([...backupSelection]);
        state.lastBroadcast = backupLastBroadcast;
        if (state.slideshowTimer) {
            clearTimeout(state.slideshowTimer);
            state.slideshowTimer = null;
        }
    });

    // Normal albümde seçilen imgA doğrudan state.selectedImageFiles'a ve yayına yansır
    assert.strictEqual(state.selectedImageFiles.has(imgA), true);
    assert.deepStrictEqual(playlist.getActiveSelectedImages(), [imgA]);

    const galleryRouter = require('../src/routes/gallery');
    const app = express();
    app.use(express.json());
    app.use(galleryRouter);
    const srv = http.createServer(app);
    await new Promise(resolve => srv.listen(0, '127.0.0.1', resolve));
    const token = auth.registerToken();
    const baseUrl = `http://127.0.0.1:${srv.address().port}`;
    try {
        // Rotasyon kapalıyken selectedImages içinde imgA bulunur, dailyRotationAlbums boştur
        const resNormal = await fetch(`${baseUrl}/api/gallery`, { headers: { 'x-admin-token': token } });
        const bodyNormal = await resNormal.json();
        assert.deepStrictEqual(bodyNormal.selectedImages, [imgA]);
        assert.deepStrictEqual(bodyNormal.dailyRotationAlbums, []);
        assert.deepStrictEqual(bodyNormal.dailyRotationLockedFiles, {});

        // Günlük rotasyon açıldığında selectedImages temizlenir ve dailyRotationAlbums içinde albüm kartı döner
        albumService.toggleAlbumDailyRotation(created.id);
        const resRot = await fetch(`${baseUrl}/api/gallery`, { headers: { 'x-admin-token': token } });
        const bodyRot = await resRot.json();
        assert.deepStrictEqual(bodyRot.selectedImages, []);
        assert.strictEqual(bodyRot.dailyRotationAlbums.length, 1);
        assert.strictEqual(bodyRot.dailyRotationAlbums[0].id, created.id);
        assert.strictEqual(bodyRot.dailyRotationLockedFiles[imgA].albumId, created.id);
        assert.strictEqual(bodyRot.dailyRotationLockedFiles[imgB].albumId, created.id);
    } finally {
        auth.activeTokens.delete(token);
        if (typeof srv.closeAllConnections === 'function') srv.closeAllConnections();
        srv.close();
    }
});

test('Günlük Rotasyon Kilidi: Rotasyon açılınca albüm ve galeri seçimleri sıfırlanır, yalnızca rotasyon görselleri görünür ve manuel değişiklik engellenir', async (t) => {
    let realImages = [];
    try {
        realImages = fs.readdirSync(cfg.IMAGES_DIR).filter(f => /\.(jpg|jpeg|png|webp)$/i.test(f));
    } catch (e) {}

    if (realImages.length < 3) {
        return;
    }

    const imgA = realImages[0];
    const imgB = realImages[1];
    const imgC = realImages[2]; // Albüm dışı bağımsız görsel

    const backupSelection = new Set(state.selectedImageFiles);
    const backupLastBroadcast = { ...state.lastBroadcast };
    const backupAlbums = [...albumService.loadAlbums()];

    albumService.saveAlbums([]);
    playlist.saveSelectedImages([imgA, imgB, imgC]);
    state.lastBroadcast = { fileName: null, time: null };

    const created = albumService.createAlbum({
        name: 'Rotasyon Kilit Testi',
        mediaFiles: [imgA, imgB],
        selectedMediaFiles: [imgA, imgB],
        isActive: true,
        schedule: { mode: 'all', dailyCount: 1, rotationOrder: 'sequential' }
    });

    const galleryRouter = require('../src/routes/gallery');
    const app = express();
    app.use(express.json());
    app.use(galleryRouter);
    const srv = http.createServer(app);
    await new Promise(resolve => srv.listen(0, '127.0.0.1', resolve));
    const token = auth.registerToken();
    const baseUrl = `http://127.0.0.1:${srv.address().port}`;

    t.after(() => {
        auth.activeTokens.delete(token);
        if (typeof srv.closeAllConnections === 'function') srv.closeAllConnections();
        srv.close();
        try { albumService.deleteAlbum(created.id); } catch (e) {}
        albumService.saveAlbums(backupAlbums);
        playlist.saveSelectedImages([...backupSelection]);
        state.lastBroadcast = backupLastBroadcast;
        if (state.slideshowTimer) {
            clearTimeout(state.slideshowTimer);
            state.slideshowTimer = null;
        }
    });

    // Günlük rotasyon açıldığında (dailyCount: 1):
    // 1) Albümün manuel selectedMediaFiles alanı sıfırlanmalı
    // 2) Albüme ait imgA ve imgB ana galeri seçiminden (state.selectedImageFiles) temizlenmeli, albüm dışı imgC korunmalı
    // 3) Yalnızca rotasyona dahil edilen 1 görsel albumActiveImages içinde dönmeli
    const rotated = albumService.updateAlbum(created.id, {
        isActive: true,
        schedule: { mode: 'daily_rotation', dailyCount: 1, rotationOrder: 'sequential' }
    });
    assert.deepStrictEqual(rotated.selectedMediaFiles, []);
    assert.strictEqual(rotated.schedule.activeRotationFiles.length, 1);
    assert.strictEqual(state.selectedImageFiles.has(imgA), false);
    assert.strictEqual(state.selectedImageFiles.has(imgB), false);
    assert.strictEqual(state.selectedImageFiles.has(imgC), true);

    const rotFile = rotated.schedule.activeRotationFiles[0];
    const nonRotFile = rotFile === imgA ? imgB : imgA;

    const resGal = await fetch(`${baseUrl}/api/gallery`, { headers: { 'x-admin-token': token } });
    const bodyGal = await resGal.json();
    assert.deepStrictEqual(bodyGal.selectedImages, [imgC]);
    assert.deepStrictEqual(bodyGal.albumActiveImages, [rotFile]);
    assert.strictEqual(bodyGal.dailyRotationLockedFiles[imgA].albumId, created.id);
    assert.strictEqual(bodyGal.dailyRotationLockedFiles[imgB].albumId, created.id);
    assert.strictEqual(bodyGal.dailyRotationLockedFiles[imgC], undefined);

    // PUT /api/gallery/selection ile rotasyon dışı albüm görselini ekleme veya rotasyon görselini çıkarma girişimleri yoksayılmalı
    const resPut = await fetch(`${baseUrl}/api/gallery/selection`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', 'x-admin-token': token },
        body: JSON.stringify({
            selectedImages: [imgC, nonRotFile],
            removedAlbumImages: [rotFile]
        })
    });
    const bodyPut = await resPut.json();
    assert.strictEqual(bodyPut.success, true);
    assert.deepStrictEqual(bodyPut.selectedImages, [imgC]);
    assert.deepStrictEqual(bodyPut.albumActiveImages, [rotFile]);
});

test('Tekil Albüm Sahipliği: Bir medya birden fazla albüme eklenemez ve /api/gallery mediaAlbumMap döner', async (t) => {
    let realImages = [];
    try {
        realImages = fs.readdirSync(cfg.IMAGES_DIR).filter(f => /\.(jpg|jpeg|png|webp)$/i.test(f));
    } catch (e) {}

    if (realImages.length < 2) {
        return;
    }

    const imgA = realImages[0];
    const imgB = realImages[1];

    const backupSelection = new Set(state.selectedImageFiles);
    const backupLastBroadcast = { ...state.lastBroadcast };
    const backupAlbums = [...albumService.loadAlbums()];

    albumService.saveAlbums([]);

    const galleryRouter = require('../src/routes/gallery');
    const app = express();
    app.use(express.json());
    app.use(albumRouter);
    app.use(galleryRouter);
    const srv = http.createServer(app);
    await new Promise(resolve => srv.listen(0, '127.0.0.1', resolve));
    const token = auth.registerToken();
    const baseUrl = `http://127.0.0.1:${srv.address().port}`;
    const headers = { 'Content-Type': 'application/json', 'x-admin-token': token };

    t.after(() => {
        auth.activeTokens.delete(token);
        if (typeof srv.closeAllConnections === 'function') srv.closeAllConnections();
        srv.close();
        albumService.saveAlbums(backupAlbums);
        state.selectedImageFiles = backupSelection;
        state.lastBroadcast = backupLastBroadcast;
        if (state.slideshowTimer) {
            clearTimeout(state.slideshowTimer);
            state.slideshowTimer = null;
        }
    });

    // Albüm 1 imgA ile oluşturulur
    const alb1 = albumService.createAlbum({
        name: 'Birinci Albüm',
        mediaFiles: [imgA],
        isActive: false
    });

    // GET /api/gallery mediaAlbumMap içinde imgA -> Birinci Albüm dönmeli, imgB boş olmalı
    const resGal = await fetch(`${baseUrl}/api/gallery`, { headers: { 'x-admin-token': token } });
    const bodyGal = await resGal.json();
    assert.deepStrictEqual(bodyGal.mediaAlbumMap[imgA], { albumId: alb1.id, albumName: 'Birinci Albüm' });
    assert.strictEqual(bodyGal.mediaAlbumMap[imgB], undefined);

    // Aynı imgA ile ikinci albüm oluşturma reddedilmeli (400)
    const resDupCreate = await fetch(`${baseUrl}/api/albums`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ name: 'İkinci Albüm', mediaFiles: [imgA] })
    });
    assert.strictEqual(resDupCreate.status, 400);

    // İkinci albüm imgB ile oluşturulabilmeli
    const alb2 = albumService.createAlbum({
        name: 'İkinci Albüm',
        mediaFiles: [imgB],
        isActive: false
    });

    // İkinci albüme PUT veya POST /media ile imgA ekleme reddedilmeli (400)
    const resDupUpdate = await fetch(`${baseUrl}/api/albums/${alb2.id}`, {
        method: 'PUT',
        headers,
        body: JSON.stringify({ mediaFiles: [imgB, imgA] })
    });
    assert.strictEqual(resDupUpdate.status, 400);

    const resDupAdd = await fetch(`${baseUrl}/api/albums/${alb2.id}/media`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ mediaFiles: [imgA] })
    });
    assert.strictEqual(resDupAdd.status, 400);

    // Albüm 1'den imgA çıkarıldıktan sonra Albüm 2'ye eklenebilmeli
    albumService.removeMediaFromAlbum(alb1.id, imgA);
    const updatedAlb2 = albumService.addMediaToAlbum(alb2.id, [imgA]);
    assert.strictEqual(updatedAlb2.mediaFiles.includes(imgA), true);
});
