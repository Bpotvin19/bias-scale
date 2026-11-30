import type { Metadata } from "next";
import "./style.css";

export const metadata: Metadata = {title:"Bias Scale",description:"Read the framing. Test the claims."};
export default function Layout({children}:{children:React.ReactNode}) {
  return <html lang="en"><body>{children}</body></html>;
}
