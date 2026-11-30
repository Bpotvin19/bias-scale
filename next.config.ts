import type { NextConfig } from "next";
import { fileURLToPath } from "node:url";

const config: NextConfig = {
  turbopack:{root:fileURLToPath(new URL(".",import.meta.url))},
  devIndicators:false,
  agentRules:false,

  serverExternalPackages:["jsdom"],
  poweredByHeader:false,
  async headers() {
    return [{source:"/:path*",headers:[
      {key:"Referrer-Policy",value:"no-referrer"},
      {key:"X-Frame-Options",value:"DENY"},
    ]}];
  },
};
export default config;
