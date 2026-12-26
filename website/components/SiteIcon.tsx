const paths = {
  arrow: 'M6 18 18 6M7 6h11v11',
  download: 'M12 3v12m-5-5 5 5 5-5M4 15v4a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-4',
  Agent: 'M12 2 2 7l10 5 10-5L12 2Zm-10 10 10 5 10-5M2 17l10 5 10-5',
  Explorer: 'M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8Zm-6 8h6m-3-3v6m-3 4h6',
  Console: 'm4 5 7 7-7 7m9 0h7',
  zoom: 'M18 10a8 8 0 1 0-16 0 8 8 0 0 0 16 0Zm-2 6 6 6M7 10h6m-3-3v6',
  close: 'M5 5l14 14M5 19 19 5',
  next: 'm9 6 6 6-6 6',
};

export function SiteIcon({ name }: { name: keyof typeof paths }) {
  return (
    <svg
      width="20"
      height="20"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.75"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      <path d={paths[name]} />
    </svg>
  );
}
