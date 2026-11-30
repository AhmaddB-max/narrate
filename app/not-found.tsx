import Link from "next/link";
import { Button } from "@/components/ui/button";

export default function NotFound() {
  return (
    <div className="flex min-h-dvh flex-col items-center justify-center gap-4 px-6 text-center">
      <p className="font-serif text-3xl">Page not found</p>
      <p className="text-muted-foreground">The page you were looking for doesn&apos;t exist.</p>
      <Button asChild variant="outline">
        <Link href="/">Go to your library</Link>
      </Button>
    </div>
  );
}
