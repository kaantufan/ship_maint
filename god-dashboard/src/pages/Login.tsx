import React, { useState, useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import { useLogin } from '@/hooks';
import { useAuthStore, selectIsAuthenticated } from '@/stores/authStore';
import { Input } from '@/components/ui/Input';
import { Button } from '@/components/ui/Button';

const Login: React.FC = () => {
  const navigate = useNavigate();
  const isAuthenticated = useAuthStore(selectIsAuthenticated);
  const loginMutation = useLogin();

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');

  useEffect(() => {
    if (isAuthenticated) {
      navigate('/', { replace: true });
    }
  }, [isAuthenticated, navigate]);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    loginMutation.mutate(
      { email, password },
      {
        onSuccess: () => {
          navigate('/', { replace: true });
        },
      },
    );
  };

  if (isAuthenticated) return null;

  return (
    <div className="min-h-screen flex items-center justify-center bg-n-bg px-4">
      <div className="w-full max-w-md rounded-xl bg-n-panel/70 backdrop-blur-xl p-8">
        {/* Logo */}
        <div className="text-center mb-8">
          <h1 className="text-3xl font-bold tracking-widest text-n-text">
            NERYTH
          </h1>
          <p className="mt-1 text-sm font-medium tracking-wider text-n-crit">
            GOD DASHBOARD
          </p>
        </div>

        {/* Form */}
        <form onSubmit={handleSubmit} className="flex flex-col gap-5">
          <Input
            label="Email"
            type="email"
            placeholder="admin@neryth.com"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            required
            autoComplete="email"
          />

          <Input
            label="Password"
            type="password"
            placeholder="Enter your password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            required
            autoComplete="current-password"
          />

          <Button
            type="submit"
            size="lg"
            loading={loginMutation.isPending}
            className="w-full mt-2"
          >
            Access Dashboard
          </Button>
        </form>

        {/* Error */}
        {loginMutation.isError && (
          <p className="mt-4 text-center text-sm text-n-crit">
            {(() => {
              const err = (loginMutation.error as any)?.response?.data?.error;
              if (!err) return (loginMutation.error as Error)?.message || 'Login failed. Please try again.';
              if (typeof err === 'string') return err;
              if (typeof err === 'object' && err.message) return String(err.message);
              return 'Login failed. Please try again.';
            })()}
          </p>
        )}
      </div>
    </div>
  );
};

export default Login;
