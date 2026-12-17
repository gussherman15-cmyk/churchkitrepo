'use strict';

// Keep unreviewed names and photos out of Windows notification history.
function createSongAlert({Notification, getWindow}) {
  let last;
  return pending => {
    const win = getWindow();
    if (!win || win.isDestroyed() || win.isFocused()) return;
    win.flashFrame(true);
    if (!Notification.isSupported()) return;
    last?.close();
    last = new Notification({
      title: 'ChurchKit · New song received',
      body: pending + (pending === 1 ? ' song is' : ' songs are') + ' waiting in SongCue.',
      silent: true
    });
    last.on('click', () => {
      if (win.isDestroyed()) return;
      if (win.isMinimized()) win.restore();
      win.focus();
      win.webContents.send('churchkit:open-songs');
    });
    last.show();
  };
}

module.exports = {createSongAlert};
