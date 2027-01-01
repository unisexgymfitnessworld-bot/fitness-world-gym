import type { Trainer } from "../../types";

const portraitStyles = [
  { background: "#fce8ef", skin: "#c9815c", hair: "#30252b", shirt: "#b51248", cut: "M13 20c0-10 5-15 11-15 8 0 12 6 11 15l-3-5c-4 2-11 2-16 0z", beard: false },
  { background: "#e8f1ee", skin: "#9c6046", hair: "#1f2428", shirt: "#365f57", cut: "M13 20c-1-9 4-15 11-15 8 0 12 6 11 15l-4-3-1-6c-5 4-10 5-17 4z", beard: true },
  { background: "#f3ece3", skin: "#d59a72", hair: "#4d332b", shirt: "#526a89", cut: "M13 19c0-9 4-14 11-14 8 0 12 6 11 15-4-1-7-4-9-7-3 4-7 6-13 6z", beard: false },
  { background: "#e9edf7", skin: "#b87553", hair: "#29262e", shirt: "#59626d", cut: "M13 20c-1-10 4-15 11-15 8 0 12 7 11 15-2-3-3-6-3-9-5 5-11 7-19 7z", beard: true },
] as const;

function avatarSeed(trainer: Trainer): number {
  const source = `${trainer.id}:${trainer.email}`.toLowerCase();
  let hash = 0;
  for (const character of source) hash = (hash * 31 + character.charCodeAt(0)) >>> 0;
  return hash;
}

const shirtColors = ["#b51248", "#365f57", "#526a89", "#a46536", "#73568d", "#59626d"] as const;

export function TrainerAvatar({ trainer, className = "" }: { trainer: Trainer; className?: string }) {
  if (trainer.avatar) {
    return <img src={trainer.avatar} alt={`${trainer.name} profile`} className={className} />;
  }

  const seed = avatarSeed(trainer);
  const portrait = portraitStyles[seed % portraitStyles.length]!;
  const shirt = shirtColors[(seed >>> 5) % shirtColors.length]!;
  return (
    <svg className={className} viewBox="0 0 48 48" role="img" aria-label={`${trainer.name} profile illustration`}>
      <circle cx="24" cy="24" r="24" fill={portrait.background} />
      <path d="M5 48c1-9 8-14 19-14s18 5 19 14" fill={shirt} />
      <path d="M19 28h10v9H19z" fill={portrait.skin} />
      <ellipse cx="24" cy="21" rx="11" ry="13" fill={portrait.skin} />
      <path d={portrait.cut} fill={portrait.hair} />
      {portrait.beard ? <path d="M14 24c1 8 5 12 10 12s9-4 10-12c-2 4-5 5-10 5s-8-1-10-5z" fill={portrait.hair} /> : null}
      <circle cx="20" cy="22" r="1" fill="#2b2525" />
      <circle cx="28" cy="22" r="1" fill="#2b2525" />
      <path d="M21 27c2 2 4 2 6 0" fill="none" stroke="#744837" strokeLinecap="round" strokeWidth="1.4" />
      <path d="M16 41c2-2 5-3 8-3s6 1 8 3" fill="none" stroke="#ffffff" strokeOpacity=".78" strokeWidth="1.5" />
    </svg>
  );
}
