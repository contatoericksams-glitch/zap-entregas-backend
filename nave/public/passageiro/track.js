"use strict";
window.NaveTrack = (() => {
  let mapState = null;
  function project(lat, lng, zoom) {
    const scale = 256 * 2 ** zoom;
    const x = (lng + 180) / 360 * scale;
    const sin = Math.sin(lat * Math.PI / 180);
    const y = (0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI)) * scale;
    return { x, y };
  }
  function renderOsm(container, points) {
    const usable = points.filter((point) => Number.isFinite(point?.lat) && Number.isFinite(point?.lng));
    if (!usable.length) { container.replaceChildren(); return; }
    const zoom = 14;
    const center = usable[0];
    const origin = project(center.lat, center.lng, zoom);
    const width = container.clientWidth || 320, height = container.clientHeight || 280;
    container.replaceChildren();
    const left = origin.x - width / 2, top = origin.y - height / 2;
    const startX = Math.floor(left / 256), startY = Math.floor(top / 256);
    const endX = Math.floor((left + width) / 256), endY = Math.floor((top + height) / 256);
    for (let x = startX; x <= endX; x++) for (let y = startY; y <= endY; y++) {
      const img = document.createElement("img");
      img.className = "tile";
      img.alt = "";
      img.src = "https://tile.openstreetmap.org/" + zoom + "/" + x + "/" + y + ".png";
      img.style.left = (x * 256 - left) + "px";
      img.style.top = (y * 256 - top) + "px";
      container.append(img);
    }
    for (const point of usable) {
      const pos = project(point.lat, point.lng, zoom);
      const marker = document.createElement(point.kind === "driver" ? "span" : "span");
      marker.className = point.kind === "driver" ? "track-driver-dot" : "track-marker";
      if (point.kind !== "driver") marker.textContent = point.label || "";
      marker.style.left = (pos.x - left) + "px";
      marker.style.top = (pos.y - top) + "px";
      container.append(marker);
    }
  }
  async function ensureGoogle(key) {
    if (window.google?.maps) return;
    await new Promise((resolve, reject) => {
      const script = document.createElement("script");
      script.src = "https://maps.googleapis.com/maps/api/js?key=" + encodeURIComponent(key);
      script.onload = resolve;
      script.onerror = reject;
      document.head.append(script);
    });
  }
  async function render(track, config) {
    const container = document.getElementById("track-map");
    const credit = document.getElementById("track-credit");
    const points = [];
    if (track?.pickup) points.push({ ...track.pickup, kind: "pickup", label: "Ponto de embarque" });
    if (track?.position) points.push({ ...track.position, kind: "driver" });
    if (config?.mapProvider === "google" && config.mapsJsKey) {
      try {
        await ensureGoogle(config.mapsJsKey);
        credit.textContent = "Google Maps";
        if (!mapState || mapState.kind !== "google") {
          container.replaceChildren();
          mapState = { kind: "google", map: new google.maps.Map(container, { center: points[0] || { lat: -24.724, lng: -53.742 }, zoom: 14, disableDefaultUI: true, styles: [{ elementType: "geometry", stylers: [{ color: "#102033" }] }, { elementType: "labels.text.fill", stylers: [{ color: "#d7e9fa" }] }] }), markers: [], line: null };
        }
        mapState.markers.forEach((marker) => marker.setMap(null));
        mapState.markers = points.map((point) => new google.maps.Marker({ map: mapState.map, position: point, label: point.kind === "pickup" ? "E" : "N", title: point.label || "Motorista" }));
        if (mapState.line) mapState.line.setMap(null);
        if (track?.route?.length) mapState.line = new google.maps.Polyline({ map: mapState.map, path: track.route, strokeColor: "#42bafa", strokeWeight: 4 });
        if (points[0]) mapState.map.setCenter(points[0]);
        return;
      } catch { mapState = null; }
    }
    credit.textContent = "© OpenStreetMap";
    mapState = { kind: "osm" };
    renderOsm(container, points);
  }
  return { render };
})();
