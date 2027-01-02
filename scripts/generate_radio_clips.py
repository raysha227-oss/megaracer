#!/usr/bin/env python3
"""Generate 66 natural British F1 Race Engineer radio voiceover MP3 clips using edge-tts."""
import asyncio
import os
import edge_tts

VOICE = "en-GB-RyanNeural"
RATE = "+6%"
PITCH = "-2Hz"
OUT_DIR = os.path.join(os.path.dirname(os.path.dirname(__file__)), "public", "radio")

CLIPS = {
    # Session & flags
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
    # Pit calls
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
    # Race state & damage
    "final_lap": "Last lap, mate. Give it everything and bring it home.",
    "puncture": "Puncture. Box this lap, box this lap.",
    "wing": "Front wing damage. Expect some push in the fast corners.",
    "sidepod": "Cooling down slightly from sidepod damage. Mind the temps.",
    "rearwing": "Lost a bit of rear load. Easy on entry.",
    "susp": "Suspension took a knock. Wheel might pull a touch.",
    "breakdown": "Stop the car, stop the car. Pull off the line safely.",
    "overheat": "Power unit temps creeping up. Lift and coast a fraction, harvest on the straight.",
    # Weather & rewards
    "weather_damp": "Few drops starting to fall. Watch the white lines, inters soon.",
    "weather_wet": "Properly wet out there now. We need full wets, box when ready.",
    "weather_dry": "Track is coming back to us, drying nicely. Slicks soon.",
    "autopilot": "Hands off, autopilot on. This lap will not count.",
    "reward_time": "Good lap. Target hit, crew found a quarter second.",
    "reward_pos": "Nice one, mate. Target position achieved, job done.",
    # All 22 driver full surnames
    "drv_ver": "Verstappen",
    "drv_had": "Hadjar",
    "drv_nor": "Norris",
    "drv_pia": "Piastri",
    "drv_lec": "Leclerc",
    "drv_ham": "Hamilton",
    "drv_rus": "Russell",
    "drv_ant": "Antonelli",
    "drv_alo": "Alonso",
    "drv_str": "Stroll",
    "drv_alb": "Albon",
    "drv_sai": "Sainz",
    "drv_law": "Lawson",
    "drv_lin": "Lindblad",
    "drv_oco": "Ocon",
    "drv_bea": "Bearman",
    "drv_hul": "Hulkenberg",
    "drv_bor": "Bortoleto",
    "drv_gas": "Gasly",
    "drv_col": "Colapinto",
    "drv_per": "Perez",
    "drv_bot": "Bottas",
    # Rival & stopped suffixes
    "rival_fake": "dummy stop, stayed out.",
    "rival_box": "has boxed. Push now.",
    "rival_exit": "is back out on fresh tyres.",
    "stopped_s1": "has stopped in sector one, yellow flag.",
    "stopped_s2": "has stopped in sector two, yellow flag.",
    "stopped_s3": "has stopped in sector three, yellow flag.",
    "stopped_gen": "has stopped off the line, yellow flag.",
    # Cause-driven SC/VSC, recovery & formation lap
    "sc_crash": "Safety car deployed, heavy incident on track. Hold your delta and watch for debris.",
    "vsc_debris": "Virtual safety car for debris clearance. Keep that delta positive.",
    "recovery_on_track": "Recovery vehicle on track clearing the car. Stay strictly on the delta.",
    "car_removed": "car has been removed and the track is clear. Be ready for green.",
    "vsc_ending": "VSC ending now, mate. Keep delta positive until the green lights.",
    "sc_in_this_lap": "Safety car in this lap. Warm the tyres and get ready for the restart.",
    "track_green": "Green flag, green flag! Push now.",
    "formation_start": "Formation lap underway. Pull away smoothly, warm the brakes and tyres.",
}


async def generate_one(name: str, text: str) -> None:
    out_path = os.path.join(OUT_DIR, f"{name}.mp3")
    if os.path.exists(out_path) and os.path.getsize(out_path) > 2000:
        return
    comm = edge_tts.Communicate(text, VOICE, rate=RATE, pitch=PITCH)
    await comm.save(out_path)
    size = os.path.getsize(out_path)
    print(f"  {name}.mp3 ({size:,} bytes)")


async def main() -> None:
    os.makedirs(OUT_DIR, exist_ok=True)
    print(f"Ensuring {len(CLIPS)} neural F1 radio clips with {VOICE} into {OUT_DIR}...")
    sem = asyncio.Semaphore(5)

    async def worker(k: str, v: str) -> None:
        async with sem:
            await generate_one(k, v)

    await asyncio.gather(*(worker(k, v) for k, v in CLIPS.items()))
    total = len([f for f in os.listdir(OUT_DIR) if f.endswith(".mp3")])
    print(f"Done. Total MP3 files: {total}")


if __name__ == "__main__":
    asyncio.run(main())
