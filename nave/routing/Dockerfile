FROM ghcr.io/project-osrm/osrm-backend:26.10.0-debian AS extract
USER root
COPY map/part-00 map/part-01 /source-map/
RUN mkdir /routing-data \
  && cat /source-map/part-00 /source-map/part-01 > /routing-data/nave.osm.pbf \
  && echo '92a417668adf0953dad0f3143966dc1dd51b559d73ca55ef6ef5170f8e9f8a57  /routing-data/nave.osm.pbf' | sha256sum -c - \
  && osrm-extract -t 2 -p /opt/car.lua /routing-data/nave.osm.pbf \
  && osrm-partition -t 2 /routing-data/nave.osrm \
  && osrm-customize -t 2 /routing-data/nave.osrm \
  && rm /routing-data/nave.osm.pbf
FROM ghcr.io/project-osrm/osrm-backend:26.10.0-debian
USER root
RUN apt-get update && apt-get install -y --no-install-recommends nodejs && rm -rf /var/lib/apt/lists/*
COPY --chown=65534:65534 --from=extract /routing-data /routing-data
COPY proxy.js /app/proxy.js
USER 65534:65534
ENTRYPOINT []
CMD ["node","/app/proxy.js"]
