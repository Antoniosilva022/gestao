import axios from 'axios';

const defaultApiBaseUrl = import.meta.env.DEV
  ? 'http://localhost:3001/api'
  : '/api';

const api = axios.create({
  baseURL: import.meta.env.VITE_API_URL || defaultApiBaseUrl
});

api.interceptors.request.use((config) => {
  const token = localStorage.getItem('token');
  if (token) config.headers.Authorization = `Bearer ${token}`;
  return config;
});

api.interceptors.response.use(
  (res) => res,
  (err) => {
    if (err.response?.status === 401) {
      const isDemoMode = localStorage.getItem('demo_mode') === '1';
      if (isDemoMode) {
        return Promise.reject(err);
      }
      localStorage.removeItem('token');
      localStorage.removeItem('usuario');
      window.location.href = '/login';
    }
    return Promise.reject(err);
  }
);

export default api;
