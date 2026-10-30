import type { SVGProps } from 'react'

type P = SVGProps<SVGSVGElement> & { size?: number }
const base = (size = 20): SVGProps<SVGSVGElement> => ({
  width: size,
  height: size,
  viewBox: '0 0 24 24',
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 1.8,
  strokeLinecap: 'round',
  strokeLinejoin: 'round',
})
const mk = (d: React.ReactNode) =>
  function Icon({ size, ...p }: P) {
    return (
      <svg {...base(size)} {...p}>
        {d}
      </svg>
    )
  }

export const IHome = mk(<path d="M3 10.5 12 3l9 7.5V20a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z" />)
export const ISearch = mk(
  <>
    <circle cx="11" cy="11" r="7" />
    <path d="m20 20-3.5-3.5" />
  </>,
)
export const ILibrary = mk(
  <>
    <path d="M4 4v16M8 4v16" />
    <path d="m12 5 4-1 4 16-4 1z" />
  </>,
)
export const IParty = mk(
  <>
    <path d="M12 3v10.5a3.5 3.5 0 1 1-2-3.16" />
    <path d="M12 3c2 1.6 4.5 2 7 2" />
  </>,
)
export const IStudio = mk(
  <>
    <path d="M4 18V6M8 20V4M12 16V8M16 19V5M20 15V9" />
  </>,
)
export const ISettings = mk(
  <>
    <circle cx="12" cy="12" r="3" />
    <path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z" />
  </>,
)
export const IPlay = ({ size = 20, ...p }: P) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" {...p}>
    <path d="M7 4.5v15a1 1 0 0 0 1.5.86l12.5-7.5a1 1 0 0 0 0-1.72L8.5 3.64A1 1 0 0 0 7 4.5z" />
  </svg>
)
export const IPause = ({ size = 20, ...p }: P) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" {...p}>
    <rect x="6" y="4" width="4" height="16" rx="1.2" />
    <rect x="14" y="4" width="4" height="16" rx="1.2" />
  </svg>
)
export const INext = mk(
  <>
    <path d="m5 4 10 8-10 8z" />
    <path d="M19 5v14" />
  </>,
)
export const IRestart = mk(
  <>
    <path d="M3 12a9 9 0 1 0 3-6.7L3 8" />
    <path d="M3 3v5h5" />
  </>,
)
export const IHeart = ({ size = 20, filled, ...p }: P & { filled?: boolean }) => (
  <svg {...base(size)} fill={filled ? 'currentColor' : 'none'} {...p}>
    <path d="M12 20.5s-7.5-4.6-9.3-9.2C1.4 7.8 3.6 4.5 7 4.5c2 0 3.6 1.1 5 3 1.4-1.9 3-3 5-3 3.4 0 5.6 3.3 4.3 6.8-1.8 4.6-9.3 9.2-9.3 9.2z" />
  </svg>
)
export const IPlus = mk(<path d="M12 5v14M5 12h14" />)
export const IQueue = mk(
  <>
    <path d="M4 6h12M4 12h12M4 18h7" />
    <path d="M18 15v6M15 18h6" />
  </>,
)
export const IMic = mk(
  <>
    <rect x="9" y="3" width="6" height="11" rx="3" />
    <path d="M5 11a7 7 0 0 0 14 0M12 18v3" />
  </>,
)
export const IUpload = mk(
  <>
    <path d="M12 16V4M7 9l5-5 5 5" />
    <path d="M4 16v3a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-3" />
  </>,
)
export const ITrash = mk(
  <>
    <path d="M4 7h16M10 11v6M14 11v6" />
    <path d="M6 7l1 13h10l1-13M9 7V4h6v3" />
  </>,
)
export const IX = mk(<path d="M6 6l12 12M18 6 6 18" />)
export const ICheck = mk(<path d="m5 12 5 5 9-10" />)
export const IAlert = mk(
  <>
    <path d="M12 3 2 20h20z" />
    <path d="M12 10v4M12 17.5v.5" />
  </>,
)
export const IFull = mk(<path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5" />)
export const IBack = mk(<path d="M15 5l-7 7 7 7" />)
export const IVolume = mk(
  <>
    <path d="M4 9v6h4l5 4V5L8 9z" />
    <path d="M17 9a4 4 0 0 1 0 6" />
  </>,
)
export const IMusic = mk(
  <>
    <circle cx="7" cy="18" r="3" />
    <circle cx="18" cy="16" r="3" />
    <path d="M10 18V5l11-2v13" />
  </>,
)
export const IShuffle = mk(
  <>
    <path d="M16 3h5v5M4 20 21 3M21 16v5h-5M15 15l6 6M4 4l5 5" />
  </>,
)
export const IUndo = mk(<path d="M9 14 4 9l5-5M4 9h11a5 5 0 0 1 0 10h-3" />)
export const IRedo = mk(<path d="m15 14 5-5-5-5M20 9H9a5 5 0 0 0 0 10h3" />)
export const ILink = mk(
  <>
    <path d="M10 14a5 5 0 0 0 7 0l3-3a5 5 0 0 0-7-7l-1 1" />
    <path d="M14 10a5 5 0 0 0-7 0l-3 3a5 5 0 0 0 7 7l1-1" />
  </>,
)
export const IDownload = mk(
  <>
    <path d="M12 4v12M7 11l5 5 5-5" />
    <path d="M4 20h16" />
  </>,
)
export const IWave = mk(<path d="M2 12h2l2-6 3 12 3-15 3 18 3-12 2 3h2" />)
export const IText = mk(<path d="M4 6h16M4 12h10M4 18h13" />)
export const IGrip = mk(
  <>
    <circle cx="9" cy="6" r=".8" />
    <circle cx="15" cy="6" r=".8" />
    <circle cx="9" cy="12" r=".8" />
    <circle cx="15" cy="12" r=".8" />
    <circle cx="9" cy="18" r=".8" />
    <circle cx="15" cy="18" r=".8" />
  </>,
)
export const IUp = mk(<path d="m6 15 6-6 6 6" />)
export const IDown = mk(<path d="m6 9 6 6 6-6" />)
export const ITv = mk(
  <>
    <rect x="3" y="5" width="18" height="12" rx="2" />
    <path d="M8 21h8" />
  </>,
)
export const IPhone = mk(
  <>
    <rect x="7" y="2.5" width="10" height="19" rx="2" />
    <path d="M11 18.5h2" />
  </>,
)
