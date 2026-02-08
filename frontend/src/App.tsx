import { BrowserRouter, Routes, Route, Navigate, useLocation } from 'react-router-dom';
import { AnimatePresence, motion } from 'framer-motion';
import { useAuthStore } from './store/authStore';

// Pages
import Login from './pages/Login';
import Dashboard from './pages/Dashboard';
import Vessels from './pages/Vessels';
import VesselDetail from './pages/VesselDetail';
import Maintenance from './pages/Maintenance';
import Personnel from './pages/Personnel';
import MyAccount from './pages/MyAccount';
import Layout from './components/Layout';

// Page transition wrapper
const pageTransition = {
    initial: { opacity: 0, y: 10 },
    animate: { opacity: 1, y: 0, transition: { duration: 0.25, ease: [0.25, 0.46, 0.45, 0.94] as const } },
    exit: { opacity: 0, y: -6, transition: { duration: 0.15, ease: [0.25, 0.46, 0.45, 0.94] as const } },
};

function AnimatedPage({ children }: { children: React.ReactNode }) {
    return (
        <motion.div
            variants={pageTransition}
            initial="initial"
            animate="animate"
            exit="exit"
        >
            {children}
        </motion.div>
    );
}

// Protected Route component
function ProtectedRoute({ children }: { children: React.ReactNode }) {
    const isAuthenticated = useAuthStore((state) => state.isAuthenticated);

    if (!isAuthenticated) {
        return <Navigate to="/login" replace />;
    }

    return <>{children}</>;
}

function AnimatedRoutes() {
    const location = useLocation();

    return (
        <AnimatePresence mode="wait">
            <Routes location={location} key={location.pathname}>
                <Route path="/login" element={<AnimatedPage><Login /></AnimatedPage>} />

                <Route
                    path="/"
                    element={
                        <ProtectedRoute>
                            <Layout />
                        </ProtectedRoute>
                    }
                >
                    <Route index element={<AnimatedPage><Dashboard /></AnimatedPage>} />
                    <Route path="vessels" element={<AnimatedPage><Vessels /></AnimatedPage>} />
                    <Route path="vessels/:id" element={<AnimatedPage><VesselDetail /></AnimatedPage>} />
                    <Route path="maintenance" element={<AnimatedPage><Maintenance /></AnimatedPage>} />
                    <Route path="personnel" element={<AnimatedPage><Personnel /></AnimatedPage>} />
                    <Route path="account" element={<AnimatedPage><MyAccount /></AnimatedPage>} />
                </Route>

                <Route path="*" element={<Navigate to="/" replace />} />
            </Routes>
        </AnimatePresence>
    );
}

function App() {
    return (
        <BrowserRouter>
            <AnimatedRoutes />
        </BrowserRouter>
    );
}

export default App;
