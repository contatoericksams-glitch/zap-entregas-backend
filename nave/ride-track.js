"use strict";

function haversineMeters(a, b) {
  if (![a?.lat, a?.lng, b?.lat, b?.lng].every(Number.isFinite)) return null;
  const rad = (n) => n * Math.PI / 180;
  const dLat = rad(b.lat - a.lat), dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return Math.round(6371000 * 2 * Math.asin(Math.min(1, Math.sqrt(h))));
}

function estimateFromDistance(meters) {
  if (!Number.isFinite(meters) || meters < 0) return null;
  const durationSeconds = Math.max(30, Math.round(meters / 8.3));
  return { distanceMeters: Math.round(meters), durationSeconds, source: "estimativa" };
}

function etaMinutes(durationSeconds) {
  if (!Number.isFinite(durationSeconds) || durationSeconds < 0) return null;
  return Math.max(1, Math.round(durationSeconds / 60));
}

function progressPercent(initialMeters, remainingMeters) {
  if (!Number.isFinite(initialMeters) || initialMeters <= 0 || !Number.isFinite(remainingMeters)) return 0;
  const done = 1 - Math.max(0, remainingMeters) / initialMeters;
  return Math.max(0, Math.min(100, Math.round(done * 100)));
}

function ratingBadge(summary) {
  const total = Number(summary?.total), average = Number(summary?.average);
  if (summary?.total != null && total === 0) return { label: "Novo", average: null, total: 0 };
  if (Number.isSafeInteger(total) && total > 0 && Number.isFinite(average) && average >= 1 && average <= 5) {
    return { label: average.toLocaleString("pt-BR", { minimumFractionDigits: 1, maximumFractionDigits: 1 }), average, total };
  }
  return { label: "Novo", average: null, total: 0 };
}

function contactLinks(whatsapp, rideHint) {
  if (!/^\d{10,15}$/.test(whatsapp || "")) return { messageUrl: null, callUrl: null, relay: false };
  const text = encodeURIComponent("Oi! Preciso falar sobre minha corrida NAVE" + (rideHint ? " " + rideHint : "") + ".");
  return {
    messageUrl: "https://wa.me/" + whatsapp + "?text=" + text,
    callUrl: "https://wa.me/" + whatsapp + "?text=" + text,
    relay: true,
  };
}

function bannerFor(status, paymentAvailable, etaMin) {
  if (status === "arriving") return "A sua Nave chegou";
  if (status === "in_progress") return "Viagem em andamento";
  if (status === "accepted" && etaMin) return "Partida em " + etaMin + " min";
  if (status === "accepted") return "Motorista a caminho do embarque";
  return "Acompanhe a corrida";
}

function createTrackRouter({ env = process.env, fetcher = globalThis.fetch } = {}) {
  const key = env.NAVE_GOOGLE_ROUTES_API_KEY || env.NAVE_GOOGLE_PLACES_API_KEY || "";
  if (env.NAVE_GOOGLE_ROUTES_LOOKUP !== "true" || !key) return null;
  return async (origin, destination) => {
    const response = await fetcher("https://routes.googleapis.com/directions/v2:computeRoutes", {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(4500),
      headers: { "X-Goog-Api-Key": key, "X-Goog-FieldMask": "routes.distanceMeters,routes.duration,routes.polyline.encodedPolyline", "Content-Type": "application/json" },
      body: JSON.stringify({
        origin: { location: { latLng: { latitude: origin.lat, longitude: origin.lng } } },
        destination: { location: { latLng: { latitude: destination.lat, longitude: destination.lng } } },
        travelMode: "DRIVE",
        routingPreference: "TRAFFIC_UNAWARE",
        languageCode: "pt-BR",
        units: "METRIC",
      }),
    });
    if (!response.ok) throw Error("rota");
    const route = (await response.json()).routes?.[0];
    const duration = typeof route?.duration === "string" ? Math.ceil(Number(route.duration.replace(/s$/, ""))) : NaN;
    if (!Number.isFinite(route?.distanceMeters) || !Number.isFinite(duration)) throw Error("rota");
    return { distanceMeters: route.distanceMeters, durationSeconds: duration, polyline: route.polyline?.encodedPolyline || "", source: "Google Maps" };
  };
}

async function lookupPlace(placeId, { env = process.env, fetcher = globalThis.fetch } = {}) {
  if (!env.NAVE_GOOGLE_PLACES_API_KEY || !/^[-\w]{6,160}$/.test(placeId || "")) return null;
  const url = new URL("https://places.googleapis.com/v1/places/" + encodeURIComponent(placeId));
  url.searchParams.set("languageCode", "pt-BR");
  const response = await fetcher(url, { method: "GET", redirect: "error", signal: AbortSignal.timeout(4000), headers: { "X-Goog-Api-Key": env.NAVE_GOOGLE_PLACES_API_KEY, "X-Goog-FieldMask": "location" } });
  if (!response.ok) return null;
  const location = (await response.json()).location;
  if (!Number.isFinite(location?.latitude) || !Number.isFinite(location?.longitude)) return null;
  return { lat: location.latitude, lng: location.longitude };
}

function decodePolyline(encoded) {
  if (typeof encoded !== "string" || !encoded) return [];
  const points = [];
  let index = 0, lat = 0, lng = 0;
  while (index < encoded.length) {
    for (const key of ["lat", "lng"]) {
      let result = 0, shift = 0, byte = 0;
      do {
        byte = encoded.charCodeAt(index++) - 63;
        result |= (byte & 0x1f) << shift;
        shift += 5;
      } while (byte >= 0x20 && index < encoded.length);
      const delta = (result & 1) ? ~(result >> 1) : (result >> 1);
      if (key === "lat") lat += delta; else lng += delta;
    }
    points.push({ lat: lat / 1e5, lng: lng / 1e5 });
  }
  return points;
}

module.exports = { haversineMeters, estimateFromDistance, etaMinutes, progressPercent, ratingBadge, contactLinks, bannerFor, decodePolyline, createTrackRouter, lookupPlace };
