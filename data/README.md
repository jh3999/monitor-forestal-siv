# Datos geográficos (`data/`)

Coloca aquí el archivo GeoJSON del límite municipal de San Ignacio de Velasco en sistema de coordenadas **WGS84 (`EPSG:4326`)**:

- Ruta esperada por defecto: `./data/municipio.geojson`
- Si tu archivo tiene otro nombre, actualiza la constante `GEOJSON_PATH` al inicio de `app.js`:

```js
const GEOJSON_PATH = "./data/municipio.geojson";
```

Se admiten geometrías `Polygon` o `MultiPolygon` en formato `FeatureCollection`, `Feature` o geometría directa.
