import { Card, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";

export interface PagePlaceholderProps {
  title: string;
  description: string;
  emptyTitle: string;
  comingSoon: string;
}

export function PagePlaceholder({
  title,
  description,
  emptyTitle,
  comingSoon,
}: PagePlaceholderProps) {
  return (
    <div className="mx-auto flex w-full max-w-5xl flex-col gap-6">
      <div className="space-y-1">
        <h1 className="font-heading text-2xl font-semibold tracking-tight">{title}</h1>
        <p className="text-muted-foreground text-sm">{description}</p>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>{emptyTitle}</CardTitle>
          <CardDescription>{comingSoon}</CardDescription>
        </CardHeader>
      </Card>
    </div>
  );
}
