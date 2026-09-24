import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';

/** Renders LLM output (GFM: lists, tables, code) as formatted text. Raw HTML in
 *  the source is not rendered, so model output can't inject markup. */
export default function Markdown({ children, className = '' }: { children: string; className?: string }) {
  return (
    <div className={`md ${className}`}>
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        components={{
          a: ({ node: _node, ...props }) => <a {...props} target="_blank" rel="noreferrer" />,
        }}
      >
        {children}
      </ReactMarkdown>
    </div>
  );
}
