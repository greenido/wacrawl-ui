import { ImageOff } from 'lucide-react';
import { cn } from '../../lib/utils';

export function MediaPlaceholder({ className, message }: { className?: string; message?: string }) {
  return (
    <div
      className={cn(
        'flex flex-col items-center justify-center gap-2 bg-slate-100 text-slate-400 dark:bg-slate-800 dark:text-slate-500',
        className,
      )}
    >
      <ImageOff className="h-6 w-6" />
      <span className="max-w-[90%] text-center text-xs leading-tight">
        {message ?? 'Media unavailable'}
      </span>
    </div>
  );
}
