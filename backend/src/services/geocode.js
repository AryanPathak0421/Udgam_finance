/**
 * Google Maps (Geocoding API): the address of a latitude / longitude, shown and kept with the attendance of an employee. The key of the environment
 * (GOOGLE_MAPS_API_KEY) is used on the server only. When it is not set, or Google does not answer, there is simply no address (the attendance is not stopped).
 */
export const mapsConfigured = () => Boolean((process.env.GOOGLE_MAPS_API_KEY || '').trim());

export async function reverseGeocodeDetails(lat, lng) {
  const key = (process.env.GOOGLE_MAPS_API_KEY || '').trim();
  const la = Number(lat);
  const ln = Number(lng);
  if (!key || !Number.isFinite(la) || !Number.isFinite(ln) || Math.abs(la) > 90 || Math.abs(ln) > 180) {
    return { address: '', pincode: '' };
  }
  try {
    const res = await fetch(
      `https://maps.googleapis.com/maps/api/geocode/json?latlng=${la},${ln}&language=en&key=${encodeURIComponent(key)}`,
      { signal: AbortSignal.timeout(6000) }
    );
    const json = await res.json();
    if (json.status !== 'OK' || !Array.isArray(json.results) || !json.results.length) {
      return { address: '', pincode: '' };
    }
    const address = String(json.results[0]?.formatted_address || '').slice(0, 300);
    let pincode = '';
    for (const result of json.results) {
      const comps = Array.isArray(result.address_components) ? result.address_components : [];
      const postal = comps.find((c) => Array.isArray(c.types) && c.types.includes('postal_code'));
      if (postal?.long_name) {
        const digits = String(postal.long_name).replace(/\D/g, '').slice(0, 6);
        if (digits.length === 6) {
          pincode = digits;
          break;
        }
      }
    }
    return { address, pincode };
  } catch {
    return { address: '', pincode: '' };
  }
}

export async function reverseGeocode(lat, lng) {
  const { address } = await reverseGeocodeDetails(lat, lng);
  return address;
}
