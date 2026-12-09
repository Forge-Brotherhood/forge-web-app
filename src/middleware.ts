import { clerkMiddleware, createRouteMatcher } from '@clerk/nextjs/server';
import { NextResponse } from 'next/server';

const isPublicRoute = createRouteMatcher([
  '/sign-in(.*)',
  '/sign-up(.*)',
  '/api/webhooks(.*)',
  '/api/invites/(.*)',  // Allow unauthenticated invite API lookups
  '/join/(.*)',         // Allow unauthenticated invite page access
  '/.well-known/(.*)',  // Apple App Site Association and other well-known files
  // Public Bible content routes (cacheable by Vercel edge)
  '/api/bible/books',
  '/api/bible/translations',
  '/api/bible/chapters',
  '/api/bible/chapter/(.*)',
  // A church website's icon, for the sources under Lumen's answers (public, cacheable)
  '/api/church-icon/(.*)',
  // Jobs/cron API routes (protected by API key, not Clerk)
  '/api/jobs/(.*)',
  '/api/cron/(.*)',
  // Dev clock (404 unless on; setting it needs the cron secret)
  '/api/dev/(.*)',
  // Model-quality evals, for the admin (every route needs the cron secret)
  '/api/evals/(.*)',
]);

export default clerkMiddleware(async (auth, req) => {
  if (!isPublicRoute(req)) {
    const { userId } = await auth();

    if (!userId) {
      const signInUrl = new URL('/sign-in', req.url);
      return NextResponse.redirect(signInUrl);
    }
  }
});

export const config = {
  matcher: [
    // Skip Next.js internals, the Workflow SDK's own routes and all static files, unless found in search params
    "/((?!_next|\\.well-known/workflow/|[^?]*\.(?:html?|css|js(?!on)|jpe?g|webp|png|gif|svg|ttf|woff2?|ico|csv|docx?|xlsx?|zip|webmanifest)).*)",
    // Always run for API routes
    "/(api|trpc)(.*)",
  ],
};
