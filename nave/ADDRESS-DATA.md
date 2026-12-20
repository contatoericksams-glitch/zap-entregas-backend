# NAVE local search

Bundled `address-index.json` is derived from © OpenStreetMap contributors,
[licensed under ODbL](https://www.openstreetmap.org/copyright).
The derived database is also available under ODbL. This license exception
does not apply to executable application code or passenger data.

Source: Geofabrik historic South Brazil sample, `sul-261201.osm.pbf`,
https://download.geofabrik.de/south-america/brazil/sul/ (snapshot 2026-12-01).
To rebuild, take the extract bbox -54.13,-24.93,-53.53,-24.55 (smart mode).
Filter `nw/addr:street w/highway nw/amenity nw/shop nw/healthcare nw/place`.
From full source extract the referenced relation geometry for r297636 and
r297725 using `osmium getid -r`; export both feature and boundary files via
`osmium export` to .geojsonseq. Run:
`python3 build-address-index.py features.geojsonseq boundaries.geojsonseq address-index.json`.

The package includes only map data. It is not a street address registry.
Street matches are suggestions; never use a street midpoint for an unknown
house number. Unlabelled places and buildings with no clear pickup entrance
require a user-sent pin. Novo Sobradinho nearby street suggestions are labelled
with the district together with municipality Toledo; no district boundaries
are inferred for routing or service eligibility.
