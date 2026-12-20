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

## IBGE CNEFE supplemental database
Official source:
https://www.ibge.gov.br/estatisticas/sociais/habitacao/38734-cadastro-nacional-de-enderecos-para-fins-estatisticos.html
Municipal Censo 2022 CSV files:
https://ftp.ibge.gov.br/Cadastro_Nacional_de_Enderecos_para_Fins_Estatisticos/Censo_Demografico_2022/Arquivos_CNEFE/CSV/Municipio/41_PR/

Run `python3 build-cnefe.py 4127700_TOLEDO.zip 4117453_OURO_VERDE_DO_OESTE.zip`.
Only original address-level coordinates are used (NV_GEO_COORD=1) for
the urban Toledo district, Novo Sobradinho and Ouro Verde do Oeste.
No person names, apartment complements, IDs or registry attributes are served.
Conflicting geocodes are retained as ambiguity markers, not averaged.
A coordinate at a mapped establishment is not a claim of an exact entrance.

Terminal Rodoviário Alcido Leonardi, address-only enrichment:
https://pmt.toledo.pr.gov.br/servicos/turismo/cooarte-cooperativa-de-artesaos-de-toledo
The coordinates remain OpenStreetMap's mapped terminal, not a verified entrance.

For the terminal quotation point, the OSM public carriageway on Rua Barão
do Rio Branco is used instead of the center of the terminal or private
bus lanes. It is a road-routing reference, not a verified door, legal
stopping point or designated boarding area.
