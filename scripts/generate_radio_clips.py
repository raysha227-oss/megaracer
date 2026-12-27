#!/usr/bin/env python3
"""Generate natural British F1 Race Engineer radio voiceover MP3 clips using edge-tts."""
import asyncio
import os
import edge_tts

VOICE = "en-GB-RyanNeural"
RATE = "+6%"
PITCH = "-2Hz"
OUT_DIR = os.path.join(os.path.dirname(os.path.dirname(__file__)), "public", "radio")

CLIPS = {
    "start_race": "Alright mate, lights out soon. Clean getaway, watch the clutch and hit your marks.",
    "start_quali": "Good gap ahead, mate. Push on the out-lap and nail the final corner.",
    "start_prac": "Track is green, nice clear space ahead. Build up the tyres.",
    "flag_sc": "Safety car is out. Mind the delta and keep warmth in the tyres.",
    "flag_vsc": "Virtual safety car, mate. Keep that delta positive.",
    "flag_yellow": "Yellow flag ahead, be ready to lift.",
    "flag_red": "Red flag, red flag. Slow down and bring it back to the pits.",
    "flag_blue": "Blue flag behind, mate. Faster car coming through, let him past safely.",
    "no_overtake_sc": "No overtaking under the safety car. Hold your position.",
    "no_overtake_giveback": "Give the place back immediately, mate. Don't risk a penalty.",
    "pen_5": "Five-second time penalty from the stewards. We'll serve it at the next pit stop.",
    "pen_10": "Ten-second time penalty from the stewards. We'll serve it at the next pit stop.",
    "pen_serve_pit": "Serving our penalty now, hands off the car until the timer clears.",
    "pit_window_right": "Pit window is open, mate. Call box when you want it, entry is on the right.",
    "pit_window_left": "Pit window is open, mate. Call box when you want it, entry is on the left.",
    "pit_req_right": "Copy, box this lap. Pit entry on the right, brake hard before the line.",
    "pit_req_left": "Copy, box this lap. Pit entry on the left, brake hard before the line.",
    "pit_in": "Limiter good. Watch the countdown for our turn-in.",
    "pit_out": "Clear exit, mate. Push past the line and build the temp.",
    "pit_missed": "Copy, stayed out. No worries, we go again next lap.",
    "pit_turnin_opt": "Mega turn-in, mate! Straight onto the marks.",
    "pit_turnin_ok": "Lovely, straight onto the marks.",
    "pit_turnin_off": "Just a touch off on the turn-in, lost a few tenths.",
    "final_lap": "Last lap, mate. Give it everything and bring it home.",
    "puncture": "Puncture. Box this lap, box this lap.",
    "wing": "Front wing damage. Expect some push in the fast corners.",
    "overheat": "Power unit temps creeping up. Lift and coast a fraction, harvest on the straight.",
    "weather_damp": "Few drops starting to fall. Watch the white lines, inters soon.",
    "weather_wet": "Properly wet out there now. We need full wets, box when ready.",
    "weather_dry": "Track is coming back to us, drying nicely. Slicks soon.",
    "autopilot": "Hands off, autopilot on. This lap will not count.",
    "reward_time": "Good lap. Target hit, crew found a quarter second.",
    "reward_pos": "Nice one, mate. Target position achieved, job done.",
}


async def generate_one(name: str, text: str) -> None:
    out_path = os.path.join(OUT_DIR, f"{name}.mp3")
    comm = edge_tts.Communicate(text, VOICE, rate=RATE, pitch=PITCH)
    await comm.save(out_path)
    size = os.path.getsize(out_path)
    print(f"  {name}.mp3 ({size:,} bytes)")


async def main() -> None:
    os.makedirs(OUT_DIR, exist_ok=True)
    print(f"Generating {len(CLIPS)} neural F1 radio clips with {VOICE} into {OUT_DIR}...")
    sem = asyncio.Semaphore(4)

    async def worker(k: str, v: str) -> None:
        async with sem:
            await generate_one(k, v)

    await asyncio.gather(*(worker(k, v) for k, v in CLIPS.items()))
    print("Done.")


if __name__ == "__main__":
    asyncio.run(main())
