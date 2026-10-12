import Link from 'next/link';
import { Bot } from 'lucide-react';

export default function NotFound() {
  return (
    <div className="min-h-screen flex items-center justify-center bg-background">
      <div className="text-center">
        <div className="text-8xl font-bold text-muted-foreground/50 mb-4">404</div>
        <div className="w-12 h-12 bg-primary/15 rounded-lg flex items-center justify-center mx-auto mb-4">
          <Bot className="w-6 h-6 text-primary" />
        </div>
        <h1 className="text-xl font-semibold text-foreground mb-2">ORRIX 找不到这个页面</h1>
        <p className="text-muted-foreground text-sm mb-6">
          这个页面不存在或已被移除
        </p>
        <Link
          href="/workspace/chat"
          className="bg-brand hover:bg-brand-muted text-brand-foreground px-5 py-2.5 rounded-md text-sm transition-colors"
        >
          回到工作台
        </Link>
      </div>
    </div>
  );
}
