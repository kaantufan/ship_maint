import { useAuthStore } from '../store/authStore';
import Layout from './Layout';

/**
 * Authorization changes must discard all shell-local state, while an
 * equivalent /auth/me reconciliation must preserve it.
 */
export default function SessionBoundLayout() {
    const sessionEpoch = useAuthStore((state) => state.sessionEpoch);
    return <Layout key={sessionEpoch} />;
}
