type QwenLogoProps = {
  className?: string;
};

/**
 * Qwen mark — purple-violet rounded tile matching ClaudeLogo's visual weight
 * with Qwen's signature geometric 6-pointed star / hex emblem inside.
 */
const QwenLogo = ({ className = 'w-5 h-5' }: QwenLogoProps) => (
  <svg
    viewBox="0 0 24 24"
    role="img"
    aria-label="Qwen"
    className={className}
    fill="none"
    xmlns="http://www.w3.org/2000/svg"
  >
    <rect x="0" y="0" width="24" height="24" rx="5.5" fill="#615CED" />
    <path
      d="M12 4.35L14.55 7.45L18.55 7.75L17.15 11.55L19.1 15.05L15.15 15.85L13.5 19.5L10.75 16.55L6.8 16.25L8.2 12.45L6.25 8.95L10.2 8.15L12 4.35Z"
      stroke="#F8F7FF"
      strokeWidth="1.55"
      strokeLinejoin="round"
    />
    <path
      d="M12 8.7L14.85 10.35V13.65L12 15.3L9.15 13.65V10.35L12 8.7Z"
      fill="#F8F7FF"
    />
  </svg>
);

export default QwenLogo;
