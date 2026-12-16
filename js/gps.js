// Eurotour · Live GPS tracking, heading cone & Wake Lock

import { S, showToast } from './state.js';

export function initGps() {
  const btn = document.getElementById('gps');
  const map = S.map;
  if (!btn || !map) return;

  let wid = null;
  let mk = null;
  let acc = null;
  let fol = false;
  let first = true;
  let lock = null;
  let selfZoom = false;

  const centerOnGps = ll => {
    selfZoom = true;
    try {
      map.setView(ll, Math.max(map.getZoom(), 14), { animate: true });
    } finally {
      selfZoom = false;
    }
  };

  const say = m => showToast(m, 3500);

  const st = () => {
    btn.classList.toggle('on', wid != null);
    btn.classList.toggle('fol', wid != null && fol);
    btn.setAttribute('aria-pressed', String(wid != null));
  };

  const wake = async () => {
    try {
      if ('wakeLock' in navigator && !lock) {
        lock = await navigator.wakeLock.request('screen');
        lock.addEventListener('release', () => {
          lock = null;
        });
      }
    } catch (e) {}
  };

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && wid != null) wake();
  });

  const off = () => {
    if (wid != null) navigator.geolocation.clearWatch(wid);
    wid = null;
    fol = false;
    if (mk) {
      map.removeLayer(mk);
      mk = null;
    }
    if (acc) {
      map.removeLayer(acc);
      acc = null;
    }
    if (lock) {
      lock.release().catch(() => {});
      lock = null;
    }
    btn.classList.remove('wait');
    st();
  };

  const pos = p => {
    btn.classList.remove('wait');
    const ll = [p.coords.latitude, p.coords.longitude];
    const a = p.coords.accuracy || 0;
    const h = p.coords.heading;
    const sp = p.coords.speed;
    if (!mk) {
      mk = L.marker(ll, {
        icon: L.divIcon({
          className: '',
          html: '<div class="me"><s></s><b></b><i></i></div>',
          iconSize: [22, 22],
          iconAnchor: [11, 11]
        }),
        zIndexOffset: 5000,
        interactive: false
      }).addTo(map);
      acc = L.circle(ll, {
        radius: a,
        color: '#1f6feb',
        weight: 1,
        opacity: 0.35,
        fillColor: '#1f6feb',
        fillOpacity: 0.08,
        interactive: false
      }).addTo(map);
    } else {
      mk.setLatLng(ll);
      acc.setLatLng(ll).setRadius(a);
    }
    const el = mk.getElement() && mk.getElement().querySelector('.me');
    if (el) {
      const hd = h != null && !isNaN(h) && (sp == null || sp > 1);
      el.classList.toggle('hd', hd);
      if (hd) el.querySelector('s').style.transform = 'rotate(' + h + 'deg)';
    }
    if (first) {
      first = false;
      centerOnGps(ll);
    } else if (fol) {
      map.panTo(ll, { animate: true, duration: 0.6 });
    }
  };

  const err = e => {
    btn.classList.remove('wait');
    say(
      e.code === 1
        ? location.protocol === 'https:'
          ? 'Нет доступа к геолокации — разрешите её для этого сайта'
          : 'Откройте карту по https-ссылке (GitHub Pages) или в приложении'
        : e.code === 3
          ? 'GPS не отвечает, пробую ещё…'
          : 'Не удалось определить местоположение'
    );
    if (e.code === 1) off();
  };

  btn.onclick = () => {
    if (!('geolocation' in navigator)) {
      say('Геолокация не поддерживается этим браузером');
      return;
    }
    if (
      !window.isSecureContext ||
      (!/^https?:$/.test(location.protocol) && location.protocol !== 'file:')
    ) {
      say('Откройте карту по https-ссылке (GitHub Pages)');
      return;
    }
    if (wid == null) {
      first = true;
      fol = true;
      btn.classList.add('wait');
      wid = navigator.geolocation.watchPosition(pos, err, {
        enableHighAccuracy: true,
        maximumAge: 3000,
        timeout: 20000
      });
      wake();
      st();
      return;
    }
    if (!fol) {
      fol = true;
      st();
      if (mk) centerOnGps(mk.getLatLng());
      return;
    }
    off();
  };

  map.on('dragstart', () => {
    if (fol) {
      fol = false;
      st();
    }
  });
  map.on('zoomstart', () => {
    if (!selfZoom && fol) {
      fol = false;
      st();
    }
  });
}
