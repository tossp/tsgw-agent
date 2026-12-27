import "./tsgw/cat-monitoring/browser-init";
import { startBackEntries } from "@/lib/back-entries";

// Runs before hydration, and so before Next's router listens for popstate.
startBackEntries();
