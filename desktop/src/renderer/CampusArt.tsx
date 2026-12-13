// Small brand mark and an original campus scene, rendered locally even offline.
export function NeoBrand() {
  return (
    <div className="brand">
      <svg viewBox="0 0 42 42" width="39" height="39" aria-hidden="true">
        <path fill="#4265ed" d="M4 16 5 5Q5 1 9 3l8 5q4-1 8 0l8-5q4-2 4 2l1 11q8 21-17 22Q-4 37 4 16" />
        <path stroke="white" strokeWidth="3.4" strokeLinecap="round" d="M14 19v3m14-3v3" />
        <path fill="none" stroke="white" strokeWidth="2.1" strokeLinecap="round" d="M17 26q2 3 4 0 2 3 4 0" />
      </svg>
      <div>
        <strong>New Neo</strong>
        <small>남서울대 챗봇</small>
      </div>
    </div>
  );
}

export function CampusArt() {
  return (
    <svg aria-hidden="true" viewBox="0 0 392 177" className="campus-art" fill="none">
      <defs>
        <linearGradient id="neo-sky" x2="0" y2="1">
          <stop stopColor="#e6f0ff" />
          <stop offset="1" stopColor="#f4f8ff" />
        </linearGradient>
        <pattern id="neo-windows" width="12" height="14" patternUnits="userSpaceOnUse">
          <rect width="6" height="8" x="2" y="3" rx="1" fill="#8bacf0" />
        </pattern>
      </defs>
      <g className="scenery">
        <path fill="url(#neo-sky)" d="M36 177Q56 97 123 92C164 87 159 49 222 46S315 57 338 97Q391 110 392 177" />
        <path d="M237 48q4-10 15-7c8-24 42-20 45 1q16-4 21 6Z" fill="#f4f9ff" stroke="#c8defa" strokeWidth="1.6" />
        <path d="M37 86q3-9 12-7c8-19 28-11 29 0q10-3 16 7Z" fill="#eaf3ff" />
        <path
          d="M273 76q5-5 10 1 2-7 9-6m-33 14q4-4 7 1 3-6 8-5M64 54q6-3 9 3 4-6 9-5"
          stroke="#95b0ed"
          strokeLinecap="round"
          strokeWidth="2"
        />
        <g fill="#c7dbff">
          <path d="M91 178V120h57v-10h39v-8h49v7h60v11h45v58Z" />
          <path d="M128 178V96h45v82M232 178V95h22v83" fill="#e2ecff" />
        </g>
        <path d="M102 176v-51h80v51m45 0v-61h61v61m3 0v-51h47v51" fill="url(#neo-windows)" />
        <path fill="#f8fbff" stroke="#adc5f9" strokeWidth="2" d="M164 176V65h58v111" />
        <path fill="#95b3ee" d="M161 66V55l32-20 32 20v11z" />
        <path fill="#718fd3" d="M193 35l32 20v11h-15z" />
        <path d="M193 36V7" stroke="#819add" strokeWidth="2.5" />
        <path d="M194 8q7-3 13 0t13-1l-2 13q-7 3-13 0t-11 0Z" fill="#5377e9" />
        <path fill="#b7cffb" d="M215 67h7v109h-7zM160 103h66v6h-66z" />
        <circle cx="193" cy="84" r="13" fill="#fff" stroke="#8ca6e4" strokeWidth="3" />
        <path d="M193 76v8l6 3" stroke="#6884c1" strokeWidth="2" strokeLinecap="round" />
        <path fill="#bdd5ff" d="M174 118h8v59h-8zm15 0h8v59h-8zm15 0h8v59h-8z" />
        {[
          [53, 130, 18],
          [84, 141, 21],
          [143, 125, 18],
          [242, 147, 13],
          [303, 139, 15],
          [348, 120, 20],
          [371, 151, 13],
        ].map(([x, y, r]) => (
          <g key={x}>
            <ellipse cx={x} cy={y} rx={r} ry={r * 1.3} fill={x % 2 ? "#a4e0d2" : "#add0fb"} />
            <path
              d={`M${x} 177V${y - 4}m0 16 -8-8m8 13 8-8`}
              stroke="#609fb4"
              strokeWidth="2"
              strokeLinecap="round"
            />
          </g>
        ))}
        <path
          fill="#88cbbe"
          d="M10 177q5-25 30-18 14-22 35 0 29-14 49 17m147 1q14-21 29-14 23-22 39 0 18-6 25 14"
        />
      </g>
      <g stroke="#243c73" strokeLinecap="round" strokeLinejoin="round" strokeWidth="3.3">
        <path d="M298 167q21 1 23-19t17-16q14 3 6 25-6 15-17 19" fill="#fff" />
        <path d="M199 176q-3-52 28-52h44q34 0 35 52" fill="#4d78f1" />
        <path
          d="M203 92l2-32q1-8 8-5l23 14q15-3 28 0l23-14q7-4 8 5l3 32c19 37-5 52-47 52s-67-14-48-52Z"
          fill="white"
        />
        <path d="m211 80 1-16 13 9m53 0 11-9 1 16" fill="#ffc9c9" stroke="none" />
        <path d="M225 103v5m50-5v5" strokeWidth="6" />
        <path d="M243 115q4 6 7 0 3 6 7 0" strokeWidth="2.7" />
        <path d="M216 116h6m56 0h6" strokeWidth="5" stroke="#ffb8b7" />
        <path d="m190 176-6-33q19-3 46 7 22-11 49-7l-6 33" fill="#ffca65" />
        <path d="M190 144v-7q23 0 40 10 18-10 43-10v7q-24 1-43 10-19-9-40-10Z" fill="#fff7df" strokeWidth="2.4" />
        <path d="M230 154v21" strokeWidth="2.2" />
        <path
          d="M192 157q-20-4-17 10c3 11 20 11 22 3q3-9-5-13Zm82 0q19-3 16 11c-2 9-21 10-22 2q-2-10 6-13Z"
          fill="#fff"
        />
      </g>
      <path
        fill="#ffb63e"
        d="M117 48q2 12 12 14-10 2-12 14-2-12-12-14 10-2 12-14m209 21q2 10 10 12-8 1-10 11-2-10-10-11 8-2 10-12"
      />
      <path d="M96 98v11m-5-5h10m217-6v9m-4-4h8" stroke="#669bfb" strokeWidth="2.6" strokeLinecap="round" />
    </svg>
  );
}
