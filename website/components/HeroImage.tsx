import Image from 'next/image';

const variants = {
  orbit: {
    srcSet: '/hero/orbit-1280.avif 1280w, /hero/orbit-1882.avif 1882w',
    sizes: '(max-width: 800px) 170vw, 100vw',
  },
  opencockpit: {
    srcSet: '/hero/opencockpit-960.avif 960w, /hero/opencockpit-1536.avif 1536w',
    sizes: '(max-width: 800px) 64vw, 38vw',
  },
};

// Reuse the same landscape candidate in the installation section. Preloading
// the <img> fallback separately would download both formats in modern browsers.
export function HeroImage({ name, lazy = false }: { name: keyof typeof variants; lazy?: boolean }) {
  return (
    <picture>
      <source type="image/avif" {...variants[name]} />
      <Image
        src={`/${name}.webp`}
        fill
        alt=""
        loading={lazy ? 'lazy' : 'eager'}
        fetchPriority={lazy ? 'low' : 'high'}
      />
    </picture>
  );
}
