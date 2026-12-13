import React from "react";
import ReactDOM from "react-dom/client";
import { RouterProvider } from "@tanstack/react-router";
import { prefetchInitialMail, router, queryClient } from "./router";
import { QueryClientProvider } from "@tanstack/react-query";
import { TooltipProvider } from "@otter/ui/components/tooltip";
import { ToastProvider } from "@otter/ui/components/toast";
import { CatalogHost } from "./extensions/catalog/host";
import { ReportProblemDialog } from "./support/report-problem";
import { reactErrorHandlers, startErrorReports } from "./error-reports";

declare const __APP_DISPLAY_NAME__: string | undefined;

export function mountApp(): void {
  const last = prefetchInitialMail();
  const path = router.history.location.pathname;
  const waitForRoute =
    /^\/(?:settings\/)?ext-/.test(path) || (path === "/" && last === "installed");
  startErrorReports(router);
  document.title = __APP_DISPLAY_NAME__ || document.title;

  const rootElement = document.getElementById("root");
  if (!rootElement) {
    throw new Error("Root element not found");
  }

  const root = ReactDOM.createRoot(rootElement, reactErrorHandlers);
  root.render(
    <React.StrictMode>
      <QueryClientProvider client={queryClient}>
        <TooltipProvider>
          <ToastProvider>
            <CatalogHost waitForRoute={waitForRoute}>
              <RouterProvider router={router} />
            </CatalogHost>
            <ReportProblemDialog />
          </ToastProvider>
        </TooltipProvider>
      </QueryClientProvider>
    </React.StrictMode>,
  );
}

if (import.meta.hot) {
  import.meta.hot.accept();
}
