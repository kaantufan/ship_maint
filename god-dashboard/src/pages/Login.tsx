import React, { useState, useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import { useLogin, useVerifyTotp } from '@/hooks';
import { useAuthStore, selectIsAuthenticated } from '@/stores/authStore';
import { Input } from '@/components/ui/Input';
import { Button } from '@/components/ui/Button';

const Login: React.FC = () => {
  const navigate = useNavigate();
  const isAuthenticated = useAuthStore(selectIsAuthenticated);
  const loginMutation = useLogin();
  const totpMutation = useVerifyTotp();

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [challengeToken, setChallengeToken] = useState('');
  const [totpCode, setTotpCode] = useState('');
  const failedMutation = totpMutation.isError ? totpMutation : loginMutation;

  useEffect(() => {
    if (isAuthenticated) {
      navigate('/', { replace: true });
    }
  }, [isAuthenticated, navigate]);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    totpMutation.reset();
    loginMutation.mutate(
      { email, password },
      {
        onSuccess: (result) => {
          if (result.mfaRequired) {
            setChallengeToken(result.challengeToken);
            return;
          }
          navigate('/', { replace: true });
        },
      },
    );
  };

  const handleTotp = (e: React.FormEvent) => {
    e.preventDefault();
    totpMutation.mutate(
      { challengeToken, totpCode },
      {
        onSuccess: () => navigate('/', { replace: true }),
        onError: (error) => {
          // A spent challenge can never succeed again; restart at the password step.
          if ((error as any)?.response?.data?.error?.code === 'ADMIN_MFA_CHALLENGE_INVALID') {
            setChallengeToken('');
            setTotpCode('');
          }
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
        {challengeToken ? (
          <form onSubmit={handleTotp} className="flex flex-col gap-5">
            <Input
              label="Authenticator code"
              inputMode="numeric"
              autoComplete="one-time-code"
              pattern="[0-9]{6}"
              maxLength={6}
              value={totpCode}
              onChange={(e) => setTotpCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
              required
              autoFocus
            />
            <Button type="submit" size="lg" loading={totpMutation.isPending} disabled={totpCode.length !== 6} className="w-full mt-2">
              Verify
            </Button>
          </form>
        ) : (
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
        )}

        {/* Error */}
        {failedMutation.isError && (
          <p className="mt-4 text-center text-sm text-n-crit" role="alert">
            {(failedMutation.error as Error)?.message || 'Login failed. Please try again.'}
          </p>
        )}
      </div>
    </div>
  );
};

export default Login;
