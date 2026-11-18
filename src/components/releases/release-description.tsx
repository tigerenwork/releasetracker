'use client';

import { useState } from 'react';
import ReactMarkdown from 'react-markdown';

const PREVIEW_LINES = 8;

/**
 * Release descriptions are markdown (release notes). Render them with
 * basic typography and, since they can be pages long, clamp long ones
 * behind an expand/collapse toggle.
 */
export function ReleaseDescription({ text }: { text: string }) {
  const [expanded, setExpanded] = useState(false);

  const collapsible = text.split('\n').length > PREVIEW_LINES;

  return (
    <div>
      <div className={`relative ${collapsible && !expanded ? 'max-h-52 overflow-hidden' : ''}`}>
        <div className="text-sm text-slate-900 leading-relaxed">
          <ReactMarkdown
            components={{
              h1: ({ children }) => (
                <h1 className="text-lg font-semibold mt-3 mb-2 first:mt-0">{children}</h1>
              ),
              h2: ({ children }) => (
                <h2 className="text-base font-semibold mt-4 mb-2">{children}</h2>
              ),
              h3: ({ children }) => (
                <h3 className="text-sm font-semibold mt-3 mb-1">{children}</h3>
              ),
              p: ({ children }) => <p className="my-1.5">{children}</p>,
              ul: ({ children }) => (
                <ul className="list-disc pl-5 my-1.5 space-y-0.5">{children}</ul>
              ),
              ol: ({ children }) => (
                <ol className="list-decimal pl-5 my-1.5 space-y-0.5">{children}</ol>
              ),
              a: ({ children, href }) => (
                <a
                  href={href}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-blue-600 hover:text-blue-800 underline"
                >
                  {children}
                </a>
              ),
              code: ({ children, className }) =>
                className ? (
                  <code className="font-mono text-xs">{children}</code>
                ) : (
                  <code className="bg-slate-100 rounded px-1 py-0.5 font-mono text-xs">
                    {children}
                  </code>
                ),
              pre: ({ children }) => (
                <pre className="bg-slate-50 border rounded-md p-3 my-2 overflow-x-auto font-mono text-xs">
                  {children}
                </pre>
              ),
              blockquote: ({ children }) => (
                <blockquote className="border-l-2 border-slate-300 pl-3 my-2 text-slate-600">
                  {children}
                </blockquote>
              ),
              hr: () => <hr className="my-3 border-slate-200" />,
              strong: ({ children }) => <strong className="font-semibold">{children}</strong>,
            }}
          >
            {text}
          </ReactMarkdown>
        </div>
        {collapsible && !expanded && (
          <div className="absolute inset-x-0 bottom-0 h-16 bg-gradient-to-t from-white to-transparent" />
        )}
      </div>
      {collapsible && (
        <button
          className="text-sm text-blue-600 hover:text-blue-800 mt-1"
          onClick={() => setExpanded(!expanded)}
        >
          {expanded ? 'Show less' : 'Show more'}
        </button>
      )}
    </div>
  );
}
