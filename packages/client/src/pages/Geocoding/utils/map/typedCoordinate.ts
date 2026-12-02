/**
 * A coordinate typed into the map's two fields, read as a position or refused
 * with the reason, which the page shows beside the fields.
 *
 * An empty field is no coordinate, though `Number("")` is 0; a position off the
 * earth is refused before a Location is started for it.
 */
export type TypedCoordinate = { lat: number; lon: number } | { refused: string };

export const readTypedCoordinate = (latText: string, lonText: string): TypedCoordinate => {
  if (!latText.trim() || !lonText.trim()) {
    return { refused: "Type both a latitude and a longitude." };
  }
  const lat = Number(latText);
  const lon = Number(lonText);
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) {
    return { refused: "Latitude and longitude are decimal numbers, such as 44.87 and 10.06." };
  }
  if (Math.abs(lat) > 90 || Math.abs(lon) > 180) {
    // an ASCII minus, the one Number() reads, for a reader who copies the range
    return { refused: "Latitude runs from -90 to 90 and longitude from -180 to 180." };
  }
  return { lat, lon };
};
