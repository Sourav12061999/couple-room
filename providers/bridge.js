// Couple Room player bridge. The Mac and Android apps inject this, after
// window.__coupleRoomSetup, at document start into every frame of a streaming
// service's page. It finds the page's main video, reports its state to the
// app, applies the room's play, pause and seek, and tells the app when the
// chooser starts a title. Plain ES5 on purpose: older Android WebViews run it.
//
// Messages to the app go through window.webkit.messageHandlers.coupleRoom
// (Mac) or window.coupleRoomNative (Android). The app sends commands with
// window.__coupleRoom.command({ op, ... }) on the top frame, which relays them
// to child frames with postMessage. Tested in tests/bridge/bridge.test.mjs.
(function () {
  'use strict';
  if (window.__coupleRoom) return;

  var setup = window.__coupleRoomSetup || {};
  var provider = String(setup.provider || '');
  var mode = setup.mode || 'browse';
  var selectOnPlay = setup.selectOnPlay === true;
  function patterns(sources) {
    var list = [];
    (sources || []).forEach(function (source) {
      try { list.push(new RegExp(source)); } catch (error) { /* ignore a bad pattern */ }
    });
    return list;
  }
  var watchPatterns = patterns(setup.watch);
  // Where the service signs people in, beyond the usual login addresses:
  // Amazon's code and verification steps live under /ap/, for example.
  var signinPatterns = patterns(setup.signin);
  var hosts = (setup.hosts || []).map(String);

  var isTop = window === window.top;
  var frameId = Math.random().toString(36).slice(2, 10);
  var expectWindowMs = 1500;
  var featureMinimumS = 300;
  // Sign-in hops through several pages, some without a password field, so it
  // only counts as over once a page that isn't part of it has settled.
  var signinSettleMs = 1500;

  var topUrl = isTop ? location.href : '';
  var topTitle = '';
  var current = null;
  var wantPlaying = false;
  var pendingSeek = null;
  var adWasShowing = false;
  var startedFor = null;
  var expected = { play: 0, pause: 0, seek: 0 };
  var lastGesture = 0;
  var lastPage = '';
  var signinActive = null;
  var signinClearSince = 0;
  // Where the film was before an ad took over its video element.
  var film = { positionMs: 0, durationMs: 0 };
  // The film alone (see showStage): whether the app asked for the whole
  // page, the player box on show, the child frames that hold a film, what
  // this frame last told its parent and the app, and the service's dialogs.
  var viewPage = false;
  var stage = null;
  var stageFrames = [];
  var reportedUp = null;
  var viewSent = '';
  var dialogOpen = false;
  var dialogCheckedAt = 0;
  var stageStyle = null;
  var stageSheet = null;
  // Frames that said they no longer hold a film, kept a moment in case they
  // are only starting a new player (the next episode), and the page whose
  // style policy kept the film-alone style sheet out.
  var leavingFrames = [];
  var frameGraceMs = 3000;
  var blockedPage = null;
  var shownSince = null;
  var boxGrowth = 1.5;
  var minimumStageShare = 0.1;
  var dialogCheckMs = 1000;
  // A page is still filling in when the film is found, so the choice of box
  // is looked at again: often at first, then now and then.
  var settlingMs = 10000;
  var lookAgainSoonMs = 1000;
  var lookAgainMs = 5000;
  var viewAttr = 'data-couple-room-view';
  var stageAttr = 'data-couple-room-stage';
  var pathAttr = 'data-couple-room-path';
  // A sign-in prompt counts: the person has to see it, and sign-in is only
  // noticed on a page as it really is.
  var dialogSelector = 'dialog[open],[role="dialog"],[role="alertdialog"],[aria-modal="true"],input[type="password"]';

  function now() { return Date.now(); }

  function post(message) {
    var text = JSON.stringify(message);
    try {
      var handlers = window.webkit && window.webkit.messageHandlers;
      if (handlers && handlers.coupleRoom) {
        handlers.coupleRoom.postMessage(text);
      } else if (window.coupleRoomNative && window.coupleRoomNative.postMessage) {
        window.coupleRoomNative.postMessage(text);
      }
    } catch (error) { /* the app is gone */ }
  }

  function pathOf(url) {
    try {
      var parsed = new URL(url);
      return parsed.pathname + parsed.search;
    } catch (error) {
      return '';
    }
  }

  function onWatchPage() {
    var path = pathOf(topUrl);
    for (var i = 0; i < watchPatterns.length; i += 1) {
      if (watchPatterns[i].test(path)) return true;
    }
    return false;
  }

  // A person's tap or key press, as opposed to the page's own autoplay.
  function personActed() {
    if (navigator.userActivation) return navigator.userActivation.isActive;
    return now() - lastGesture < expectWindowMs;
  }
  ['pointerdown', 'mousedown', 'touchstart', 'keydown'].forEach(function (type) {
    window.addEventListener(type, function (event) { if (event.isTrusted) lastGesture = now(); }, true);
  });

  function expect(op) { expected[op] = now() + expectWindowMs; }
  function isExpected(op) { return now() <= expected[op]; }

  function adShowing() {
    return !!document.querySelector('.html5-video-player.ad-showing, .html5-video-player.ad-interrupting');
  }

  // Netflix stops playback with an error when a page writes currentTime, so
  // its own player API is used there.
  function netflixPlayer() {
    if (provider !== 'netflix') return null;
    try {
      var videoPlayer = window.netflix.appContext.state.playerApp.getAPI().videoPlayer;
      var ids = videoPlayer.getAllPlayerSessionIds() || [];
      var id = null;
      for (var i = 0; i < ids.length; i += 1) {
        if (String(ids[i]).indexOf('watch') === 0) { id = ids[i]; break; }
      }
      if (id === null && ids.length > 0) id = ids[0];
      return id === null ? null : videoPlayer.getVideoPlayerBySessionId(id);
    } catch (error) {
      return null;
    }
  }

  function durationMs(video) {
    return isFinite(video.duration) && video.duration > 0 ? video.duration * 1000 : 0;
  }

  function collectVideos(root, into) {
    var videos = root.querySelectorAll('video');
    for (var i = 0; i < videos.length; i += 1) into.push(videos[i]);
    return into;
  }

  function allVideos() {
    var videos = collectVideos(document, []);
    if (videos.length > 0 || !document.body) return videos;
    var walker = document.createTreeWalker(document.body, NodeFilter.SHOW_ELEMENT);
    var node = walker.currentNode;
    while (node) {
      if (node.shadowRoot) collectVideos(node.shadowRoot, videos);
      node = walker.nextNode();
    }
    return videos;
  }

  // The largest long video, or any video on a watch page (its duration may
  // not be known yet). Where the page doesn't change when a title starts,
  // as on Prime Video's detail pages, only a feature-length video counts:
  // the trailer that autoplays there isn't the film.
  function mainVideo() {
    var videos = allVideos();
    var watch = onWatchPage() && !selectOnPlay;
    var minimumMs = selectOnPlay ? featureMinimumS * 1000 : 30000;
    var best = null;
    var bestScore = 0;
    for (var i = 0; i < videos.length; i += 1) {
      var video = videos[i];
      var rect = video.getBoundingClientRect();
      var area = Math.max(1, rect.width * rect.height);
      var long = durationMs(video) >= minimumMs;
      if (!long && !watch) continue;
      var score = area * (long ? 2 : 1);
      if (score > bestScore) {
        best = video;
        bestScore = score;
      }
    }
    return best;
  }

  // During an ad the video element plays the ad, so its time and length are
  // the ad's: the film's place from before the ad is reported instead, and
  // the video isn't ready for the room until the film is back.
  function state(video) {
    var duration = durationMs(video);
    var ad = adShowing();
    if (!ad) film = { positionMs: Math.round((video.currentTime || 0) * 1000), durationMs: Math.round(duration) };
    return {
      t: 'video',
      frame: frameId,
      positionMs: film.positionMs,
      durationMs: film.durationMs,
      paused: video.paused,
      waiting: !video.paused && video.readyState < 3,
      ended: !ad && video.ended,
      muted: video.muted,
      rate: video.playbackRate,
      ad: ad,
      ready: !ad && video.readyState >= 2 && duration > 0 && !video.seeking,
    };
  }

  function report() {
    if (current) post(state(current));
  }

  function doPlay(video) {
    expect('play');
    var player = netflixPlayer();
    try {
      if (player && player.play) {
        player.play();
      } else {
        var result = video.play();
        if (result && result.catch) result.catch(function () { /* blocked; the app sees it paused */ });
      }
    } catch (error) { /* ignore */ }
  }

  function doPause(video) {
    expect('pause');
    var player = netflixPlayer();
    try {
      if (player && player.pause) player.pause();
      else video.pause();
    } catch (error) { /* ignore */ }
  }

  function doSeek(video, ms) {
    expect('seek');
    var player = netflixPlayer();
    try {
      if (player && player.seek) player.seek(Math.round(ms));
      else video.currentTime = Math.max(0, ms) / 1000;
    } catch (error) { /* ignore */ }
  }

  // Applies queued intent once there is a video and no ad in the way.
  function settle() {
    var video = current;
    if (!video || adShowing()) return;
    if (pendingSeek !== null && video.readyState >= 1) {
      var target = pendingSeek;
      pendingSeek = null;
      doSeek(video, target);
    }
    if (mode !== 'watch') return;
    if (wantPlaying && video.paused && !video.ended) doPlay(video);
    if (!wantPlaying && !video.paused) doPause(video);
  }

  function onPlay() {
    if (mode !== 'watch' || adShowing()) return;
    if (!isExpected('play') && personActed()) {
      wantPlaying = true;
      post({ t: 'user', op: 'play', positionMs: Math.round(current.currentTime * 1000) });
    } else if (!wantPlaying) {
      doPause(current);
    }
    report();
  }

  function onPause() {
    if (mode !== 'watch' || adShowing() || current.ended) return report();
    if (!isExpected('pause') && personActed()) {
      wantPlaying = false;
      post({ t: 'user', op: 'pause', positionMs: Math.round(current.currentTime * 1000) });
    }
    report();
  }

  function onSeeked() {
    if (mode === 'watch' && !adShowing() && !isExpected('seek') && personActed()) {
      post({ t: 'user', op: 'seek', positionMs: Math.round(current.currentTime * 1000) });
    }
    report();
  }

  var listeners = { play: onPlay, pause: onPause, seeked: onSeeked, playing: report, waiting: report, ended: report, loadedmetadata: settle, canplay: settle };

  function attach(video) {
    var type;
    if (current) {
      for (type in listeners) current.removeEventListener(type, listeners[type]);
    }
    current = video;
    if (!video) {
      post({ t: 'gone', frame: frameId });
      return;
    }
    for (type in listeners) video.addEventListener(type, listeners[type]);
    settle();
  }

  // Browse mode: the chooser started a title. Trailers on browse and detail
  // pages don't count: the page must be a watch page and, where the address
  // doesn't change when a title starts, the video must be a full feature.
  function checkStarted() {
    var video = current;
    if (mode !== 'browse' || !video || video.paused || video.readyState < 3 || adShowing() || !onWatchPage()) return;
    if (selectOnPlay && (durationMs(video) < featureMinimumS * 1000 || video.muted)) return;
    var key = topUrl + '|' + (video.currentSrc || video.src);
    if (startedFor === key) return;
    startedFor = key;
    post({
      t: 'started', url: topUrl, title: topTitle,
      positionMs: Math.round(video.currentTime * 1000), durationMs: Math.round(durationMs(video)),
    });
    doPause(video);
  }

  function visiblePassword() {
    var inputs = document.querySelectorAll('input[type=password]');
    for (var i = 0; i < inputs.length; i += 1) {
      var rect = inputs[i].getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0 && getComputedStyle(inputs[i]).visibility !== 'hidden') return true;
    }
    return false;
  }

  function serviceHost(host) {
    for (var i = 0; i < hosts.length; i += 1) {
      if (host === hosts[i] || host.slice(-(hosts[i].length + 1)) === '.' + hosts[i]) return true;
    }
    return false;
  }

  function offService() {
    var host = location.hostname;
    if (hosts.length === 0 || !host) return false;
    return !serviceHost(host);
  }

  // A sign-in page: a login address, the service's own sign-in steps, a
  // page off the service's sites (Google's, for YouTube), or a password field.
  function signinPage() {
    var path = location.pathname;
    if (/(login|signin|sign-in|account\/login)/i.test(path) || offService() || visiblePassword()) return true;
    for (var i = 0; i < signinPatterns.length; i += 1) {
      if (signinPatterns[i].test(path)) return true;
    }
    return false;
  }

  function checkSignin() {
    if (signinPage()) {
      signinClearSince = 0;
      if (signinActive !== true) {
        signinActive = true;
        post({ t: 'signin', active: true });
      }
      return;
    }
    if (!signinClearSince) signinClearSince = now();
    if (signinActive !== false && now() - signinClearSince >= signinSettleMs) {
      signinActive = false;
      post({ t: 'signin', active: false });
    }
  }

  // The film alone. While watching, the top frame shows only the player's
  // box (the picture with the subtitle and button layers beside it) and
  // hides the rest of the page. Nothing is removed or moved: attributes mark
  // the box and its ancestors, one style sheet does the rest, and taking the
  // attributes away restores the page. A film playing in a child frame (as
  // Crunchyroll's does) is shown by showing that frame.

  function parentOf(node) {
    if (node.parentElement) return node.parentElement;
    var root = node.getRootNode ? node.getRootNode() : null;
    return root && root.host ? root.host : null;
  }

  function within(outer, node) {
    for (var at = node; at; at = parentOf(at)) {
      if (at === outer) return true;
    }
    return false;
  }

  function viewport() {
    var root = document.documentElement;
    return { w: root.clientWidth || window.innerWidth, h: root.clientHeight || window.innerHeight };
  }

  function shown(el) {
    var rect = el.getBoundingClientRect();
    if (rect.width < 1 || rect.height < 1) return null;
    var style = getComputedStyle(el);
    return style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0 ? null : rect;
  }

  // Something of the page beside the player: a title row, a column, a
  // header. A player's own layers (subtitles, its buttons, shading) are
  // drawn over the picture or within the player's area; the page's other
  // parts never cover the picture.
  function strays(node, box, area, picture) {
    var lists = [node.children, node.shadowRoot ? node.shadowRoot.children : []];
    for (var l = 0; l < lists.length; l += 1) {
      for (var i = 0; i < lists[l].length; i += 1) {
        var child = lists[l][i];
        if (child === box) continue;
        var rect = shown(child);
        if (!rect) continue;
        var inside = rect.left >= area.left - 4 && rect.top >= area.top - 4 && rect.right <= area.right + 4 && rect.bottom <= area.bottom + 4;
        var over = Math.min(rect.right, picture.right) - Math.max(rect.left, picture.left) > 2 &&
          Math.min(rect.bottom, picture.bottom) - Math.max(rect.top, picture.top) > 2;
        if (!inside && !over) return true;
      }
    }
    return false;
  }

  // The largest ancestor of the video that holds nothing but the player:
  // the layers a player stacks over its video are in, and the page around
  // it is not. Each step may grow the player's area by half at most. Only
  // an element of the document itself can be styled.
  function playerBox(video) {
    var picture = video.getBoundingClientRect();
    if (picture.width < 1 || picture.height < 1) return null;
    var box = video;
    var area = { left: picture.left, top: picture.top, right: picture.right, bottom: picture.bottom };
    for (var node = parentOf(video); node && node !== document.body && node !== document.documentElement; node = parentOf(node)) {
      var outer = node.getBoundingClientRect();
      var width = Math.max(area.right, outer.right) - Math.min(area.left, outer.left);
      var height = Math.max(area.bottom, outer.bottom) - Math.min(area.top, outer.top);
      if (width > (area.right - area.left) * boxGrowth + 1 || height > (area.bottom - area.top) * boxGrowth + 1) break;
      if (strays(node, box, area, picture)) break;
      box = node;
      area = {
        left: Math.min(area.left, outer.left), top: Math.min(area.top, outer.top),
        right: Math.max(area.right, outer.right), bottom: Math.max(area.bottom, outer.bottom),
      };
    }
    while (box && box.getRootNode && box.getRootNode() !== document) box = parentOf(box);
    return box && box !== document.body && box !== document.documentElement ? box : null;
  }

  // This frame's own film, or a frame inside it that reported one, the
  // largest on show; an ad's small player never counts.
  function stageCandidate() {
    var view = viewport();
    var minimum = view.w * view.h * minimumStageShare;
    var best = null;
    var bestArea = minimum;
    function consider(el, frame) {
      var rect = el.getBoundingClientRect();
      var area = rect.width * rect.height;
      if (area >= bestArea) {
        best = { el: el, frame: frame };
        bestArea = area;
      }
    }
    var own = current ? playerBox(current) : null;
    if (own) consider(own, false);
    // A frame counts while it says it holds a film; the one on show also
    // while it starts a new player.
    var frames = document.getElementsByTagName('iframe');
    for (var i = 0; i < frames.length; i += 1) {
      var win = frames[i].contentWindow;
      var onShow = !!stage && stage.frame && stage.el === frames[i];
      if (onShow ? frameHolds(win) : stageFrames.indexOf(win) >= 0) consider(frames[i], true);
    }
    return best;
  }

  function frameHolds(win) {
    if (stageFrames.indexOf(win) >= 0) return true;
    for (var i = 0; i < leavingFrames.length; i += 1) {
      if (leavingFrames[i].win === win) return now() - leavingFrames[i].at < frameGraceMs;
    }
    return false;
  }

  function holdsFilm() {
    if (current) {
      var rect = current.getBoundingClientRect();
      if (rect.width >= 1 && rect.height >= 1) return true;
    }
    var frames = document.getElementsByTagName('iframe');
    for (var i = 0; i < frames.length; i += 1) {
      if (stageFrames.indexOf(frames[i].contentWindow) >= 0) return true;
    }
    return false;
  }

  // A frame tells its parent whether it holds a film.
  function reportUp() {
    var has = holdsFilm();
    if (has === reportedUp) return;
    reportedUp = has;
    try { window.parent.postMessage({ __coupleRoomStage: has }, '*'); } catch (error) { /* detached */ }
  }

  // A dialog of the service's own, outside the player, that is on show: an
  // age check, a sign-in, "still watching?". Read with the page as it is,
  // not as the film-alone style sheet leaves it.
  function inView(rect) {
    var view = viewport();
    return rect.width >= 1 && rect.height >= 1 && rect.right > 0 && rect.bottom > 0 && rect.left < view.w && rect.top < view.h;
  }

  function dialogShowing(box) {
    var found = document.querySelectorAll(dialogSelector);
    for (var i = 0; i < found.length; i += 1) {
      var el = found[i];
      if (box && (within(box, el) || within(el, box))) continue;
      if (!inView(el.getBoundingClientRect())) continue;
      if (el.closest && el.closest('[aria-hidden="true"],[inert]')) continue;
      if (el.checkVisibility) {
        if (el.checkVisibility({ opacityProperty: true, visibilityProperty: true, contentVisibilityAuto: true })) return true;
        continue;
      }
      var style = getComputedStyle(el);
      if (style.visibility !== 'hidden' && style.display !== 'none' && Number(style.opacity) > 0) return true;
    }
    return false;
  }

  // While the film is shown alone, dialogs are hidden with everything else,
  // so they are looked at with the page restored for a moment, and only when
  // one may be there.
  function dialogArrived() {
    if (now() - dialogCheckedAt < dialogCheckMs) return false;
    dialogCheckedAt = now();
    var found = document.querySelectorAll(dialogSelector);
    var maybe = false;
    for (var i = 0; i < found.length && !maybe; i += 1) {
      var el = found[i];
      if (within(stage.el, el) || within(el, stage.el)) continue;
      maybe = inView(el.getBoundingClientRect());
    }
    if (!maybe) return false;
    var root = document.documentElement;
    root.removeAttribute(viewAttr);
    var open = dialogShowing(stage.el);
    root.setAttribute(viewAttr, 'player');
    return open;
  }

  function inFullScreen() {
    return !!(document.fullscreenElement || document.webkitFullscreenElement);
  }

  // The box is still in the page, still drawn, and still holds the film.
  function stageHolds() {
    var el = stage.el;
    if (!el.isConnected) return false;
    var rect = el.getBoundingClientRect();
    if (rect.width < 1 || rect.height < 1) return false;
    if (stage.frame) return frameHolds(el.contentWindow);
    if (!current || !within(el, current)) return false;
    var picture = current.getBoundingClientRect();
    return picture.width >= 1 && picture.height >= 1;
  }

  // The marked ancestors are still the box's ancestors: the page may have
  // moved it.
  function pathHolds() {
    var node = parentOf(stage.el);
    for (var i = 0; i < stage.path.length; i += 1, node = node && parentOf(node)) {
      if (node !== stage.path[i] || !node.hasAttribute(pathAttr)) return false;
    }
    return !node;
  }

  function mark() {
    stage.el.setAttribute(stageAttr, '');
    stage.path = [];
    for (var node = parentOf(stage.el); node; node = parentOf(node)) {
      node.setAttribute(pathAttr, '');
      stage.path.push(node);
    }
  }

  function unmark() {
    stage.el.removeAttribute(stageAttr);
    for (var i = 0; i < stage.path.length; i += 1) stage.path[i].removeAttribute(pathAttr);
    stage.path = [];
  }

  // A frame, or a box that already fills the view, is sized to the view and
  // lays itself out again. Any other box keeps the size the page gave it and
  // is scaled to fit, centred, so the service's layout inside it is untouched.
  function stageCss(view) {
    var on = 'html[' + viewAttr + '="player"]';
    var marked = '[' + stageAttr + ']';
    var width = stage.fill ? view.w : stage.w;
    var height = stage.fill ? view.h : stage.h;
    // Padding given in percent would grow with the view, as the view is now
    // the box's container: the page's own pixels are kept.
    var padding = stage.fill ? '' : 'padding:' + stage.padding + '!important;';
    var scale = stage.fill ? 1 : Math.min(view.w / width, view.h / height);
    var x = (view.w - width * scale) / 2;
    var y = (view.h - height * scale) / 2;
    var unset = 'transform:none!important;translate:none!important;scale:none!important;rotate:none!important;';
    return on + '{overflow:hidden!important;background:#000!important}' +
      on + '>body{overflow:hidden!important;background:#000!important;visibility:hidden!important}' +
      on + ' body *:not(' + marked + '):not(' + marked + ' *){visibility:hidden!important}' +
      on + ' [' + pathAttr + ']{' + unset + 'filter:none!important;backdrop-filter:none!important;' +
        '-webkit-backdrop-filter:none!important;perspective:none!important;contain:none!important;' +
        'container-type:normal!important;will-change:auto!important;clip-path:none!important;' +
        'mask:none!important;-webkit-mask:none!important;content-visibility:visible!important}' +
      on + ' ' + marked + marked + '{position:fixed!important;inset:auto!important;left:0!important;top:0!important;' +
        'margin:0!important;width:' + width + 'px!important;height:' + height + 'px!important;' + padding +
        'min-width:0!important;min-height:0!important;max-width:none!important;max-height:none!important;' +
        'box-sizing:border-box!important;visibility:visible!important;z-index:2147483647!important;' + unset +
        'transform-origin:0 0!important;transform:translate(' + x + 'px,' + y + 'px) scale(' + scale + ')!important;' +
        'background-color:#000!important}';
  }

  function showStage(next) {
    var rect = next.el.getBoundingClientRect();
    var view = viewport();
    stage = {
      el: next.el, frame: next.frame, path: [], w: rect.width, h: rect.height, vw: -1, vh: -1,
      since: shownSince === null ? now() : shownSince, lookedAt: now(),
      padding: paddingOf(next.el), fill: next.frame || (rect.width >= view.w - 2 && rect.height >= view.h - 2),
    };
    mark();
    document.documentElement.setAttribute(viewAttr, 'player');
    refreshStage();
  }

  function paddingOf(el) {
    var style = getComputedStyle(el);
    return [style.paddingTop, style.paddingRight, style.paddingBottom, style.paddingLeft].join(' ');
  }

  function hideStage() {
    document.documentElement.removeAttribute(viewAttr);
    unmark();
    stage = null;
  }

  // With the page as it really is for a moment, is there a better box now
  // that more of the page has arrived?
  function lookAgain() {
    var wait = now() - stage.since < settlingMs ? lookAgainSoonMs : lookAgainMs;
    if (now() - stage.lookedAt < wait) return;
    stage.lookedAt = now();
    var root = document.documentElement;
    root.removeAttribute(viewAttr);
    var next = stageCandidate();
    root.setAttribute(viewAttr, 'player');
    if (next && next.el === stage.el) return;
    var since = stage.since;
    hideStage();
    if (next) {
      shownSince = since;
      showStage(next);
      shownSince = null;
    }
  }

  function sheetInPlace() {
    if (stageSheet) return document.adoptedStyleSheets.indexOf(stageSheet) >= 0;
    return !!stageStyle && stageStyle.isConnected;
  }

  function writeSheet(css) {
    if (!stageStyle && window.CSSStyleSheet && document.adoptedStyleSheets) {
      try {
        if (!stageSheet) stageSheet = new CSSStyleSheet();
        stageSheet.replaceSync(css);
        if (document.adoptedStyleSheets.indexOf(stageSheet) < 0) document.adoptedStyleSheets = document.adoptedStyleSheets.concat([stageSheet]);
        return;
      } catch (error) {
        stageSheet = null;
      }
    }
    if (!stageStyle || !stageStyle.isConnected) {
      stageStyle = document.createElement('style');
      stageStyle.setAttribute('data-couple-room', '');
      (document.head || document.documentElement).appendChild(stageStyle);
    }
    stageStyle.textContent = css;
  }

  // Keeps the marks and the style sheet in place if the page took them away
  // or moved the box, and fits the box again when the view changes size.
  // False when the style sheet didn't take.
  function refreshStage() {
    var root = document.documentElement;
    if (!stage.el.hasAttribute(stageAttr) || !pathHolds()) {
      unmark();
      mark();
    }
    if (!root.hasAttribute(viewAttr)) root.setAttribute(viewAttr, 'player');
    var fresh = !sheetInPlace();
    for (var pass = 0; pass < 2; pass += 1) {
      var view = viewport();
      if (!fresh && view.w === stage.vw && view.h === stage.vh) break;
      if (stage.vw >= 0 && !stage.fill) {
        root.removeAttribute(viewAttr);
        var rect = stage.el.getBoundingClientRect();
        var padding = paddingOf(stage.el);
        root.setAttribute(viewAttr, 'player');
        if (rect.width >= 1 && rect.height >= 1) {
          stage.w = rect.width;
          stage.h = rect.height;
          stage.padding = padding;
        }
      }
      stage.vw = view.w;
      stage.vh = view.h;
      writeSheet(stageCss(view));
      fresh = false;
    }
    return getComputedStyle(stage.el).position === 'fixed';
  }

  // The app hears whether the film is shown alone, and whether a dialog of
  // the service's is keeping the page on show.
  function tellApp(always) {
    if (!isTop) return;
    var key = (stage ? 'player' : 'page') + (dialogOpen ? ' dialog' : '');
    if (!always && key === viewSent) return;
    viewSent = key;
    post({ t: 'view', player: !!stage, dialog: dialogOpen });
  }

  function checkStage() {
    if (!isTop) {
      reportUp();
      return;
    }
    var want = mode === 'watch' && onWatchPage() && !viewPage && signinActive !== true && !inFullScreen() && blockedPage !== topUrl;
    if (stage && (!want || !stageHolds())) hideStage();
    if (stage && dialogArrived()) {
      hideStage();
      dialogOpen = true;
    }
    if (stage) lookAgain();
    if (!stage && want) {
      var next = stageCandidate();
      dialogOpen = dialogShowing(next ? next.el : null);
      if (next && !dialogOpen) showStage(next);
    } else if (!want) {
      dialogOpen = false;
    }
    if (stage && !refreshStage()) {
      // The page's style policy kept the style sheet out: leave the page be.
      hideStage();
      blockedPage = topUrl;
    }
    tellApp(false);
  }

  function relay(command) {
    var frames = window.frames;
    for (var i = 0; i < frames.length; i += 1) {
      try { frames[i].postMessage({ __coupleRoom: command }, '*'); } catch (error) { /* detached */ }
    }
  }

  // A new address may be a new title: forget the last film's place.
  function setTop(url) {
    if (url !== topUrl) film = { positionMs: 0, durationMs: 0 };
    topUrl = url;
  }

  function checkPage() {
    if (!isTop) return;
    setTop(location.href);
    topTitle = document.title || '';
    var page = topUrl + '\n' + topTitle;
    if (page !== lastPage) {
      lastPage = page;
      post({ t: 'page', url: topUrl, title: topTitle });
      tellApp(true);
      relay({ op: 'top', url: topUrl, title: topTitle });
    }
    checkSignin();
  }

  function tick() {
    checkPage();
    var video = mainVideo();
    if (video !== current) attach(video);
    checkStage();
    if (!current) return;
    var ad = adShowing();
    if (adWasShowing && !ad) settle();
    adWasShowing = ad;
    checkStarted();
    report();
  }

  function handle(command) {
    if (!command || typeof command !== 'object') return;
    switch (command.op) {
      case 'mode':
        // The app repeats the mode on each new page, in case a page started
        // with an old setup; the same mode again changes nothing.
        if (command.mode === mode) break;
        mode = command.mode;
        startedFor = null;
        // Entering watch mode holds the video until the room says play.
        if (mode === 'watch') wantPlaying = false;
        settle();
        break;
      case 'top':
        if (!isTop) {
          setTop(String(command.url || ''));
          topTitle = String(command.title || '');
          // The parent may be a new page: tell it again about this frame's film.
          reportedUp = null;
        }
        break;
      case 'view':
        // The app asked for the whole page, or for the film alone again.
        viewPage = command.page === true;
        break;
      case 'play':
      case 'pause':
        wantPlaying = command.op === 'play';
        settle();
        break;
      case 'seek':
        if (typeof command.ms === 'number' && isFinite(command.ms)) {
          pendingSeek = command.ms;
          settle();
        }
        break;
      case 'rate':
        if (current && typeof command.rate === 'number' && command.rate >= 0.5 && command.rate <= 2) {
          try { current.playbackRate = command.rate; } catch (error) { /* ignore */ }
        }
        break;
      default:
        return;
    }
    relay(command);
    report();
    checkStage();
  }

  window.addEventListener('message', function (event) {
    var data = event.data;
    if (!data || typeof data !== 'object') return;
    if (data.__coupleRoomHello === true && event.source) {
      try {
        event.source.postMessage({ __coupleRoom: { op: 'top', url: topUrl, title: topTitle } }, '*');
        event.source.postMessage({ __coupleRoom: { op: 'mode', mode: mode } }, '*');
      } catch (error) { /* detached */ }
      return;
    }
    // A child frame holds a film, or no longer does. Only the service's own
    // frames are believed.
    if (typeof data.__coupleRoomStage === 'boolean' && event.source) {
      var host = '';
      try { host = new URL(event.origin).hostname; } catch (error) { /* opaque */ }
      if (!host || !serviceHost(host)) return;
      var source = event.source;
      var at = stageFrames.indexOf(source);
      // A frame that holds a film again is no longer leaving; one that says
      // again that it doesn't keeps the moment it first said so.
      leavingFrames = leavingFrames.filter(function (entry) {
        return now() - entry.at < frameGraceMs && !(data.__coupleRoomStage && entry.win === source);
      });
      if (data.__coupleRoomStage && at < 0) stageFrames.push(source);
      if (!data.__coupleRoomStage && at >= 0) {
        stageFrames.splice(at, 1);
        leavingFrames.push({ win: source, at: now() });
      }
      if (stageFrames.length > 16) stageFrames.shift();
      return;
    }
    if (data.__coupleRoom && event.source === window.parent && !isTop) handle(data.__coupleRoom);
  });

  if (isTop) {
    ['pushState', 'replaceState'].forEach(function (name) {
      var original = history[name];
      history[name] = function () {
        var result = original.apply(this, arguments);
        setTimeout(checkPage, 0);
        return result;
      };
    });
    window.addEventListener('popstate', checkPage);
    window.addEventListener('hashchange', checkPage);
  } else {
    try { window.parent.postMessage({ __coupleRoomHello: true }, '*'); } catch (error) { /* detached */ }
  }

  window.__coupleRoom = { command: handle, version: 1 };
  setInterval(tick, 250);
  tick();
})();
