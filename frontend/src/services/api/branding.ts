import api from '../client';

export const brandingAPI = {
    getPublic: async (subdomain?: string) => {
        const { data } = await api.get('/branding/public', { params: { subdomain } });
        return data.data;
    },
    get: async () => {
        const { data } = await api.get('/branding');
        return data.data;
    },
    update: async (payload: {
        primaryColor?: string;
        secondaryColor?: string;
        accentColor?: string;
        appTitle?: string;
        supportEmail?: string;
        supportUrl?: string;
    }) => {
        const { data } = await api.put('/branding', payload);
        return data.data;
    },
    uploadLogo: async (file: File) => {
        const formData = new FormData();
        formData.append('file', file);
        const { data } = await api.post('/branding/logo', formData, {
            headers: { 'Content-Type': 'multipart/form-data' },
        });
        return data.data;
    },
    uploadFavicon: async (file: File) => {
        const formData = new FormData();
        formData.append('file', file);
        const { data } = await api.post('/branding/favicon', formData, {
            headers: { 'Content-Type': 'multipart/form-data' },
        });
        return data.data;
    },
    uploadLoginBg: async (file: File) => {
        const formData = new FormData();
        formData.append('file', file);
        const { data } = await api.post('/branding/login-bg', formData, {
            headers: { 'Content-Type': 'multipart/form-data' },
        });
        return data.data;
    },
    deleteLogo: async () => {
        const { data } = await api.delete('/branding/logo');
        return data;
    },
    reset: async () => {
        const { data } = await api.put('/branding/reset');
        return data.data;
    },
};
