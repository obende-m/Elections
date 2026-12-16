import { useState } from 'react';
import { Outlet } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

/**
 * Wraps the signed-out account pages (forgot password, reset password, invitation), which call the API but
 * sit outside the admin and platform layouts. It has its own client, so nothing read here is kept after sign-in.
 */
export function AccountLayout() {
  const [queryClient] = useState(() => new QueryClient());
  return (
    <QueryClientProvider client={queryClient}>
      <Outlet />
    </QueryClientProvider>
  );
}
