// Amber circled "F": a Vehicle loan whose status is "For Seizing". Drawn like the red T (TenureOverMark) and
// shown right beside it on the dashboard follow-up lists. `show` comes from the backend (status === "For Seizing").
const ForSeizingMark = ({ show }) => {
  if (!show) return null;
  return (
    <span
      role="img"
      aria-label="For Seizing"
      className="inline-flex shrink-0 items-center justify-center w-[15px] h-[15px] rounded-full border-[1.5px] border-amber-500 bg-white text-[9px] font-bold leading-none text-amber-500"
    >
      F
    </span>
  );
};

export default ForSeizingMark;
