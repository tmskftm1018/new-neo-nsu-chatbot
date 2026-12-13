const paths = {
  clock: "M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0M12 7v5l3 2",
  layers: "m2 7 10-5 10 5-10 5L2 7Zm0 5 10 5 10-5M2 17l10 5 10-5",
  photo:
    "M5 4h14q2 0 2 2v12q0 2-2 2H5q-2 0-2-2V6q0-2 2-2ZM3 17l5-5 4 4 3-3 6 6M17 9a1.5 1.5 0 1 1-3 0 1.5 1.5 0 1 1 3 0Z",
  clip: "m20 11-9 9a5.65 5.65 0 0 1-8-8l9-9a4 4 0 0 1 5.7 5.7l-9 9a2.25 2.25 0 1 1-3.2-3.2l8.6-8.6",
  send: "M12 20V4m-7 7 7-7 7 7",
  gear: "M10 2h4l.7 2.7L17 6l2.7-.8 2 3.5-2 2v2.6l2 2-2 3.5L17 18l-2.3 1.3L14 22h-4l-.7-2.7L7 18l-2.7.8-2-3.5 2-2v-2.6l-2-2 2-3.5L7 6l2.3-1.3L10 2ZM15.4 12a3.4 3.4 0 1 1-6.8 0 3.4 3.4 0 1 1 6.8 0",
  chat: "M6 3h12q3 0 3 3v9q0 3-3 3h-8l-6 4v-4q-1-.5-1-3V6q0-3 3-3ZM8 9h8M8 13h5",
  spark: "M10 4q1 8 8 9-7 1-8 9-1-8-8-9 7-1 8-9ZM19 2v6m-3-3h6",
  diagonal: "M5 19 19 5M7 5h12v12",
  next: "m9 6 6 6-6 6",
  tick: "m4 12 5 5L20 6",
  copy: "M8 8h12v13H8zM4 16V4h11",
  refresh: "M20 10a8 8 0 1 0-1 7M20 4v6h-6",
  list: "M4 6h16M4 12h16M4 18h16",
  moon: "M20.7 14.8A9 9 0 0 1 9.2 3.3a9 9 0 1 0 11.5 11.5Z",
  sun: "M17 12a5 5 0 1 1-10 0 5 5 0 1 1 10 0M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1 1m12 12 1 1M5 19l1-1M18 6l1-1",
  search: "M20 20l-4.8-4.8M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0M7 10h6",
  page: "M14 3H5v18h14V8l-5-5v5h5M9 12h6M9 16h4",
  calendar: "M4 6h16v15H4zM4 10h16M8 3v5M16 3v5M8 15h3",
  study: "M2 9l10-5 10 5-10 5zM6 11v5q6 5 12 0v-5M22 9v7",
  book: "M12 6q-5-3-10-1v14q5-2 10 1 5-3 10-1V5q-5-2-10 1v14",
  school: "M2 9l10-6 10 6H2M5 12v6M10 12v6M14 12v6M19 12v6M2 21h20",
  arrow: "M5 12h14m-6-6 6 6-6 6",
  plus: "M12 5v14M5 12h14",
  info: "M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0M12 11v5M12 8v.2",
};

export function Icon({ name }: { name: keyof typeof paths }) {
  return (
    <svg
      aria-hidden="true"
      width="18"
      height="18"
      viewBox="0 0 24 24"
      stroke="currentColor"
      fill="none"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={paths[name]} />
    </svg>
  );
}
