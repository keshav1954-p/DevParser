import axios from 'axios';

export async function checkHealth(signal: AbortSignal) {
  try {
    const { data, status } = await axios.get((import.meta.env.VITE_API_URL || '/api') + '/v1/health', {
      signal, timeout: 5000, validateStatus: () => true
    });
    const healthy = status === 200 && data?.success === true &&
      data?.data?.status === 'ok' && data?.error === null;
    return {
      status: healthy ? 'Connected' : 'Unhealthy',
      detail: healthy ? 'HTTP 200 · API reported ok.' : 'HTTP ' + status + ' · Expected a healthy API response.'
    };
  } catch {
    return { status: 'Unavailable', detail: 'No HTTP response received. Check that the API is running and retry.' };
  }
}
