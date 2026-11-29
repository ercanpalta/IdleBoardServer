const state = require('./src/state');
require('./src/app');
const media = require('./src/services/media');
const settings = require('./src/services/settings');
const activity = require('./src/services/activity');
const playlist = require('./src/services/playlist');
const album = require('./src/services/album');
const slideshow = require('./src/services/slideshow');
const { startWatcher } = require('./src/services/watcher');
const { startHttpServer } = require('./src/services/httpServer');

playlist.loadSelectedImages();
album.loadAlbums();
album.startAlbumScheduler();
settings.loadServerSettings();
activity.loadActivityLog();
media.ensureThumbnails();

// Sunucu ilk açıldığında seçili veya aktif albüm görselleri varsa yayını anında başlat
if (playlist.getActiveSelectedImages().length > 0 && !state.isPlaybackPaused && !state.isImagePinned) {
    slideshow.slideshowTick();
}

startWatcher();
slideshow.restartSlideshowTimer();

startHttpServer(state.serverPort);
