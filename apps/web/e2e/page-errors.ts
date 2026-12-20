type PageErrorSource = {
  on(event: "pageerror", handler: (error: Error) => void): void;
};

// A reload aborts TanStack Start's in-flight client entry import. Chromium
// reports that as a page error even when the next document boots. A failed
// import of any other module is still a product error.
export function isAbortedClientEntryImport(message: string): boolean {
  return (
    message.startsWith("Failed to fetch dynamically imported module:") &&
    message.includes(
      "@tanstack/react-start/dist/plugin/default-entry/client.tsx",
    )
  );
}

export function trackPageErrors(page: PageErrorSource): string[] {
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => {
    if (!isAbortedClientEntryImport(error.message)) {
      pageErrors.push(error.message);
    }
  });
  return pageErrors;
}
