# Natural Earth reference geometry

Made with Natural Earth. Free vector and raster map data at https://www.naturalearthdata.com/.

Natural Earth data is in the public domain. Its terms permit modification and commercial use:
https://www.naturalearthdata.com/about/terms-of-use/.

Retained source datasets, from the repository maintained by Natural Earth coauthor Nathaniel Vaughn Kelso:

- Land (110m): https://raw.githubusercontent.com/nvkelso/natural-earth-vector/master/geojson/ne_110m_land.geojson
- Country polygons (110m): https://raw.githubusercontent.com/nvkelso/natural-earth-vector/master/geojson/ne_110m_admin_0_countries.geojson
- Country polygons (50m): https://raw.githubusercontent.com/nvkelso/natural-earth-vector/master/geojson/ne_50m_admin_0_countries.geojson
- Admin-1 boundaries (10m lines): https://raw.githubusercontent.com/nvkelso/natural-earth-vector/master/geojson/ne_10m_admin_1_states_provinces_lines.geojson
- Rivers & lake centerlines (50m): https://raw.githubusercontent.com/nvkelso/natural-earth-vector/master/geojson/ne_50m_rivers_lake_centerlines.geojson
- Lakes (50m): https://raw.githubusercontent.com/nvkelso/natural-earth-vector/master/geojson/ne_50m_lakes.geojson
- Roads (10m): https://raw.githubusercontent.com/nvkelso/natural-earth-vector/master/geojson/ne_10m_roads.geojson
- Populated places (10m): https://raw.githubusercontent.com/nvkelso/natural-earth-vector/master/geojson/ne_10m_populated_places.geojson
- Marine polygons (50m): https://raw.githubusercontent.com/nvkelso/natural-earth-vector/master/geojson/ne_50m_geography_marine_polys.geojson

Additional boundary datasets used by the board map components (轮廓地图 / 瓦片地图):

- China provinces outside Xinjiang: DataV.GeoJSON (阿里云 DataV 地理数据, https://geo.datav.aliyun.com/areas_v3/bound/100000_full.json).
  仅供演示参考, 边界数据以官方标准地图为准: http://bzdt.ch.mnr.gov.cn/.
- Xinjiang boundaries use the 1 January 2026 snapshot of CTAmap v2.0 by Cheng, R., Xiao, C.,
  Wang, Y. and Hu, Y. Source and author citation at https://doi.org/10.5281/zenodo.22179207.
  Licensed under CC BY 4.0 (https://creativecommons.org/licenses/by/4.0/).
  The Xinjiang subset was converted from GeoPackage to GeoJSON, grouped by administrative code,
  and rounded to six decimal places. The provincial outline was simplified with a 0.00001-degree tolerance.
  Other supported drill-down boundaries load from DataV.GeoAtlas.
- The 2026 additions use © OpenStreetMap contributors (https://www.openstreetmap.org/copyright).
  Caohu uses the project-area outline and its ten constituent townships were checked for coverage
  against relation 20461470, version 16 (https://www.openstreetmap.org/relation/20461470/history/16).
  Cenling uses relation 20378208, version 11 (https://www.openstreetmap.org/relation/20378208/history/11).
  Caohu was aligned to the existing Xinjiang outline. Cenling was aligned to the former Yecheng
  and Tashkurgan boundaries. Corresponding old areas were cut back to remove overlaps.
  The resulting files `areas/650000.geojson`, `areas/653100.geojson`, and `areas/653000.geojson`
  are available under ODbL 1.0 (https://opendatacommons.org/licenses/odbl/1-0/).
- US states: PublicaMundi MappingAPI sample data (originally US Census Bureau cartographic boundaries),
  https://raw.githubusercontent.com/PublicaMundi/MappingAPI/master/data/geojson/us-states.json.

The local GIS assets render these source polygon rings, simplified basemap vectors, and labels offline.
The data records the referenced boundary versions and the alignment described above.
They are reference geometry for scene composition, not a surveyed map or a full GIS tile engine.
