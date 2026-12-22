'use client';
import { ClerkProvider, useAuth } from "@clerk/nextjs";
import { ConvexReactClient, useMutation } from "convex/react";
import { ConvexProviderWithClerk } from "convex/react-clerk";
import { ReactNode, useEffect, useRef } from "react";
import { Toaster, toast } from "sonner";
import { api } from "@/convex/_generated/api";
import { ConfirmProvider } from "@/components/ui/confirm-dialog";
import { ErrorReporter } from "@/components/ErrorReporter";
import { getErrorMessage } from "@/lib/utils";


const convex = new ConvexReactClient(process.env.NEXT_PUBLIC_CONVEX_URL! as string);

// Auto-initialize user on sign-in
function UserInitializer({ children }: { children: ReactNode }) {
  const { isSignedIn } = useAuth();
  const ensureUser = useMutation(api.auth.ensureUser);
  const hasInitialized = useRef(false);

  // Keep <html data-session> (app/layout.tsx) current after a sign-in or
  // sign-out, so the marketing header is right after a client-side visit.
  useEffect(() => {
    if (isSignedIn === undefined) return;
    document.documentElement.toggleAttribute("data-session", isSignedIn);
  }, [isSignedIn]);
  
  useEffect(() => {
    // Only run once per mount when user is signed in
    if (isSignedIn && !hasInitialized.current) {
      hasInitialized.current = true;
      // A deactivated account or an email linked to another sign-in can't
      // continue: say so instead of failing silently.
      ensureUser().catch((error) => {
        console.error(error);
        toast.error(getErrorMessage(error, "We couldn't finish signing you in"), { duration: 10_000 });
      });
    }
  }, [isSignedIn, ensureUser]);
  
  return <>{children}</>;
}

function ConvexClientProvider({ children }: { children: ReactNode }) {
  return (
    <ConvexProviderWithClerk client={convex} useAuth={useAuth}>
      <UserInitializer>
        <ErrorReporter />
        {children}
      </UserInitializer>
    </ConvexProviderWithClerk>
  );
}

export function Providers({ children }: { children: ReactNode }) {
  return (
    <ClerkProvider
      appearance={{
        elements: {
          formButtonPrimary:
            "bg-purple-600 hover:bg-purple-700 text-white",
          card: "shadow-lg",
          headerTitle: "text-gray-900",
          headerSubtitle: "text-gray-600",
          socialButtonsBlockButton:
            "border-gray-300 hover:bg-gray-50",
          formFieldInput:
            "border-gray-300 focus:border-purple-500 focus:ring-purple-500",
          footerActionLink: "text-purple-600 hover:text-purple-700",
        },
      }}
    >
      <ConvexClientProvider>
        <ConfirmProvider>
          {children}
        </ConfirmProvider>
        <Toaster
          position="top-right"
          toastOptions={{
            style: {
              background: "white",
              border: "1px solid #e5e7eb",
            },
            classNames: {
              success: "border-green-500",
              error: "border-red-500",
            },
          }}
        />
      </ConvexClientProvider>
    </ClerkProvider>
  );
}