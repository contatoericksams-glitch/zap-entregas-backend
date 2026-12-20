FROM ghcr.io/project-osrm/osrm-backend:26.10.0-debian AS extract
USER root
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates curl osmium-tool && rm -rf /var/lib/apt/lists/*
RUN mkdir /routing-data && curl --fail --location --retry 2 --max-time 300 \
    https://download.geofabrik.de/south-america/brazil/sul/sul-261201.osm.pbf -o /tmp/sul.osm.pbf \
  && osmium extract -s smart -S types=restriction -b -54.13,-24.93,-53.53,-24.55 /tmp/sul.osm.pbf -o /routing-data/nave.osm.pbf \
  && rm /tmp/sul.osm.pbf \
  && osrm-extract -t 2 -p /opt/car.lua /routing-data/nave.osm.pbf \
  && osrm-partition -t 2 /routing-data/nave.osrm \
  && osrm-customize -t 2 /routing-data/nave.osrm \
  && rm /routing-data/nave.osm.pbf
FROM ghcr.io/project-osrm/osrm-backend:26.10.0-debian
USER root
RUN apt-get update && apt-get install -y --no-install-recommends nodejs && rm -rf /var/lib/apt/lists/*
COPY --from=extract /routing-data /routing-data
COPY proxy.js /app/proxy.js
USER 65534:65534
ENTRYPOINT []
CMD ["node","/app/proxy.js"]
