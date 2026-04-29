import api from '../client';

export const registrationAPI = {
    checkSubdomain: async (subdomain: string) => {
        const { data } = await api.get(`/register/check-subdomain/${subdomain}`);
        return data;
    },
    register: async (payload: {
        companyName: string;
        subdomain: string;
        email: string;
        password: string;
        fullName: string;
        turnstileToken?: string;
    }) => {
        const { data } = await api.post('/register', payload);
        return data;
    },
};
