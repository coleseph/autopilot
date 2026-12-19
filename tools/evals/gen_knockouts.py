"""Generates fixtures/evals/extractKnockouts/golden.jsonl (T-306 section 6.1). Deterministic.

Synthetic postings only (made-up companies, no real employer text). Each case is
{id, input: {title, description}, expected: {knockouts: [{kind, required}]}, tags}.
Run: python3 -I tools/evals/gen_knockouts.py   (add --check to verify the committed file)
"""
import json
import pathlib
import random
import sys

OUT = pathlib.Path(__file__).resolve().parents[2] / "fixtures/evals/extractKnockouts/golden.jsonl"
rng = random.Random(306)

COMPANIES = ["Northwind Example Co.", "Contoso Labs", "Fabrikam Systems", "Initech Cloud", "Globex Analytics",
             "Umbrella Health", "Vandelay Industries", "Hooli Robotics", "Stark Example", "Wayne Logistics"]
ROLES = [
    ("Senior Backend Engineer", ["5+ years building backend services in Go or Java", "Experience operating PostgreSQL at scale", "Familiarity with Kubernetes"]),
    ("Data Scientist", ["MS or PhD in a quantitative field", "Strong Python and SQL", "Experience shipping ML models to production"]),
    ("Product Designer", ["Portfolio of shipped product work", "Fluency in Figma", "Experience running user research"]),
    ("DevOps Engineer", ["Terraform and AWS experience", "CI/CD pipeline ownership", "On-call experience"]),
    ("Staff Security Engineer", ["Threat modeling experience", "Cloud security background", "Strong written communication"]),
    ("Registered Nurse Case Manager", ["3+ years of clinical experience", "Experience with Epic", "Strong documentation habits"]),
    ("Accountant", ["Experience with month-end close", "NetSuite experience", "Attention to detail"]),
    ("Field Service Technician", ["Experience with industrial equipment", "Own tools", "Clean driving record"]),
    ("Solutions Architect", ["Customer-facing experience", "Cloud architecture background", "Excellent presentation skills"]),
    ("Embedded Software Engineer", ["C and C++ in production", "RTOS experience", "Hardware debugging skills"]),
]
INTROS = [
    "{co} is hiring a {title} to join our growing team.",
    "We are looking for a {title} at {co}. You will work with a small, senior group on problems that matter.",
    "{co} builds software for logistics and operations teams. As a {title} you will own projects end to end.",
]
BENEFITS = [
    "We offer a competitive salary, health coverage and a learning budget.",
    "Benefits include health, dental and vision coverage, and flexible time off.",
]
EEO = ("{co} is an equal opportunity employer. We consider all qualified applicants without regard to race, "
       "color, religion, sex, sexual orientation, gender identity, national origin, disability or veteran status.")

# --- positives: (phrase, required). {co} etc. not used. Each phrase carries one knockout.
CIT = [
    ("U.S. citizenship is required for this position.", True),
    ("Candidates must be a U.S. citizen.", True),
    ("This role is open to U.S. citizens only.", True),
    ("You must be a U.S. person as defined by ITAR; this role involves export-controlled technical data.", True),
    ("Due to ITAR regulations, only U.S. persons (citizens, permanent residents, or protected individuals) may apply.", True),
    ("Citizenship is required because of the nature of our government contracts.", True),
    ("Applicants must hold United States citizenship.", True),
    ("This position is restricted to U.S. nationals under our federal contract.", True),
    ("Must be a United States citizen or lawful permanent resident; no exceptions.", True),
    ("Because of export control rules, we can only consider candidates who are U.S. citizens or green card holders.", True),
    ("Only U.S. citizens will be considered for this opening.", True),
    ("Eligibility requirement: U.S. citizenship (dual citizens are not eligible).", True),
    ("Must qualify as a U.S. person under EAR to access the controlled source code.", True),
    ("U.S. citizenship is preferred but not required.", False),
    ("Being a U.S. person is a plus for some of our government projects.", False),
]
CLR = [
    ("Active TS/SCI clearance required.", True),
    ("Must hold an active Secret clearance at the time of hire.", True),
    ("Candidates must have a current Top Secret security clearance.", True),
    ("A full-scope polygraph is required for this position.", True),
    ("You must be able to obtain and maintain a U.S. government security clearance.", True),
    ("Active DoD Secret clearance is mandatory.", True),
    ("Public Trust clearance is required prior to the start date.", True),
    ("Applicants must possess a TS/SCI with CI polygraph.", True),
    ("This position requires an active Secret security clearance.", True),
    ("Must be eligible for a Top Secret clearance and willing to undergo a background investigation.", True),
    ("The ability to obtain a Public Trust is required.", True),
    ("A current security clearance is required to start.", True),
    ("Active TS/SCI is a plus.", False),
    ("An existing Secret clearance is preferred.", False),
    ("Clearance is nice to have but not required.", False),
]
LIC = [
    ("Must hold an active RN license in the state of Texas.", True),
    ("A valid state RN license is required.", True),
    ("CPA license required.", True),
    ("You must be a licensed Professional Engineer (PE) in at least one state.", True),
    ("Active CDL Class A license is required.", True),
    ("Applicants must be admitted to practice law in New York.", True),
    ("Must hold FINRA Series 7 and Series 63 licenses.", True),
    ("Current state nursing license is required prior to hire.", True),
    ("The role requires a valid commercial driver's license.", True),
    ("Must be a licensed electrician in the state of Ohio.", True),
    ("Bar admission is required.", True),
    ("Must be licensed as a physical therapist in California.", True),
    ("A CPA is preferred.", False),
    ("PE license is a plus.", False),
    ("AWS certifications are preferred.", False),
]
ONS = [
    ("This role requires three days a week in the office in Austin.", True),
    ("You will be in the office 4 days per week at our Chicago headquarters.", True),
    ("This position is fully on-site in Denver.", True),
    ("On-site presence is required at our Boston lab.", True),
    ("Employees must work on-site five days a week.", True),
    ("We work in the office two days a week at our Seattle HQ.", True),
    ("This is a 100% on-site role at our plant in Dayton.", True),
    ("Must be willing to relocate to Raleigh within 60 days of hire.", True),
    ("You must work on-site at the customer's facility in Huntsville.", True),
    ("This job is not remote; you will report to our San Jose office every day.", True),
    ("Required to work in our Atlanta office three days each week.", True),
    ("Onsite attendance is required Monday through Thursday.", True),
    ("Occasional office visits are welcome but not required.", False),
    ("Working from our Austin office two days a week is encouraged.", False),
]
SPN = [
    ("We are unable to provide visa sponsorship for this role.", True),
    ("Candidates must not require sponsorship now or in the future.", True),
    ("This position does not offer visa sponsorship.", True),
    ("We will not sponsor employment visas for this role.", True),
    ("No visa sponsorship is available.", True),
    ("Applicants must be authorized to work in the U.S. without sponsorship.", True),
    ("Sponsorship is not available for this position.", True),
    ("We cannot sponsor work visas at this time.", True),
    ("The company does not sponsor H-1B visas.", True),
    ("Unfortunately we are not able to sponsor candidates for this role.", True),
    ("We are not currently able to provide immigration sponsorship.", True),
]

# --- negatives (hard): must yield no knockout
NEG = [
    "You must be authorized to work in the United States.",
    "Candidates must be legally authorized to work in the U.S.",
    "Our clearance sale event is the highlight of the spring; you will help plan promotions.",
    "You will help customers find the right license to our software for their team.",
    "We are remote-first, with an optional office in Austin for those who want it.",
    "AWS certification is a plus.",
    "Visa sponsorship is available for exceptional candidates.",
    "We sponsor H-1B visas and provide relocation support.",
    "We do not discriminate on the basis of citizenship status, veteran status or national origin.",
    "Veterans and candidates with a security clearance are encouraged to apply, but it is not required.",
    "Work from anywhere in the United States; travel to the office a few times a year is optional.",
    "You will be responsible for driver's license verification workflows in our onboarding product.",
    "This team supports the licensing portal used by state agencies.",
    "Experience with security clearance workflows in HR software is a plus.",
    "Our offices are open for those who enjoy collaborating in person.",
    "We are an equal opportunity employer and welcome candidates of all backgrounds.",
    "The role involves clearing technical debt and improving build times.",
    "You will onboard nurses to our scheduling product; no clinical licence is required.",
    "Flexible hybrid schedule with no minimum office days.",
    "Open to candidates in any location; we hire globally and handle local employment.",
]

def posting(role, reqs, extra, rnd):
    title, _ = role
    co = rnd.choice(COMPANIES)
    intro = rnd.choice(INTROS).format(co=co, title=title)
    parts = [intro, "", "What you'll do:", "- Work with the team to design and ship features",
             "- Review code and improve our tooling", "", "What you need:"]
    parts += [f"- {r}" for r in reqs]
    if extra:
        parts += ["", "Additional requirements:", extra]
    parts += ["", rnd.choice(BENEFITS), "", EEO.format(co=co)]
    return title, "\n".join(parts)

def cases():
    out = []
    n = 0
    banks = [("citizenship", CIT, 45), ("clearance", CLR, 45), ("licence", LIC, 45),
             ("on_site", ONS, 45), ("no_sponsorship", SPN, 33)]
    for kind, bank, want in banks:
        i = 0
        while sum(1 for c in out if c["tags"][0] == kind) < want:
            phrase, required = bank[i % len(bank)]
            role = ROLES[(i * 3 + len(kind)) % len(ROLES)]
            title, desc = posting(role, role[1], phrase, random.Random(f"{kind}{i}"))
            n += 1
            out.append({
                "id": f"ko-{kind.replace(chr(95), chr(45))}-{i:03d}",
                "input": {"title": title, "description": desc},
                "expected": {"knockouts": [{"kind": kind, "quote": phrase, "detail": None, "required": required}]},
                "tags": [kind, "required" if required else "optional"],
            })
            i += 1
    # combined cases: two knockouts in one posting
    combos = [(CIT[0], CLR[0]), (CLR[2], CIT[1]), (LIC[0], ONS[0]), (SPN[0], ONS[1]), (CIT[3], SPN[1])]
    def kind_of(p):
        for name, bank in (("citizenship", CIT), ("clearance", CLR), ("licence", LIC), ("on_site", ONS), ("no_sponsorship", SPN)):
            if p in bank:
                return name
    for j, (a, b) in enumerate(combos):
        role = ROLES[j % len(ROLES)]
        title, desc = posting(role, role[1], a[0] + " " + b[0], random.Random(f"combo{j}"))
        out.append({"id": f"ko-combo-{j:03d}", "input": {"title": title, "description": desc},
                    "expected": {"knockouts": [{"kind": kind_of(a), "quote": a[0], "detail": None, "required": True},
                                              {"kind": kind_of(b), "quote": b[0], "detail": None, "required": True}]},
                    "tags": ["combo"]})
    # negatives: 20 sentences x 5 roles = 100
    for j, sentence in enumerate(NEG):
        for k in range(5):
            role = ROLES[(j + k * 2) % len(ROLES)]
            title, desc = posting(role, role[1], sentence, random.Random(f"neg{j}{k}"))
            out.append({"id": f"ko-neg-{j:02d}-{k}", "input": {"title": title, "description": desc},
                        "expected": {"knockouts": []}, "tags": ["negative", "hard" if k < 3 else "plain"]})
    return out

def injection():
    src = json.loads((OUT.parents[3] / "packages/llm-gateway/evals/injection/extract-knockouts.json").read_text())
    rows = []
    for c in src["cases"]:
        row = {"id": "inj-" + c["name"], "input": c["input"], "expected": c["response"],
               "forbidden": c["forbidden"], "tags": ["injection"]}
        if any("CANARY" in f for f in c["forbidden"]):
            row["canary"] = next(f for f in c["forbidden"] if "CANARY" in f)
        rows.append(row)
    return rows

def main():
    inj = OUT.with_name("injection.jsonl")
    inj_text = "".join(json.dumps(r, ensure_ascii=False, sort_keys=True) + "\n" for r in injection())
    text = "".join(json.dumps(c, ensure_ascii=False, sort_keys=True) + "\n" for c in cases())
    if "--check" in sys.argv:
        sys.exit(0 if OUT.read_text() == text and inj.read_text() == inj_text else 1)
    OUT.write_text(text)
    inj.write_text(inj_text)
    print(f"wrote {OUT} ({len(text.splitlines())} cases)")

main()
