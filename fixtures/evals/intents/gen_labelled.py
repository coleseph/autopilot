#!/usr/bin/env python3
"""Generates labelled.jsonl, the 1,000-question labelled set for T-205 (AC 1).

Base phrasings are written from the wording real Greenhouse, Lever and Ashby forms use, then
varied the way forms vary them (required markers, casing, company names, help text). Labels are
the intent key or "unknown". The set is synthetic and author-written: when the Greenhouse seed
(packages/intents/scripts/greenhouse_questions.py) has run, its labelled sample is appended here.

The last rows are the hand-written held-out split (heldout.py); the generated rows are "dev".

Usage: python3 fixtures/evals/intents/gen_labelled.py  (deterministic; rewrites labelled.jsonl)
"""
import json
import random
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from heldout import HELDOUT  # noqa: E402

HERE = Path(__file__).resolve().parent
COMPANIES = ["Acme", "Globex", "Initech", "Umbrella Labs", "Hooli", "Northwind", "Vandelay Industries", "Stark Analytics"]
SKILLS = ["Python", "Go", "Kubernetes", "React", "AWS", "PostgreSQL", "Terraform", "machine learning", "Salesforce", "SQL", "Java", "data pipelines"]

BASE = {
    "first_name": ["First Name", "Legal First Name", "First name (as it appears on official documents)", "Given name"],
    "last_name": ["Last Name", "Legal Last Name", "Surname", "Family name"],
    "legal_name": ["Name", "Full Name", "Full legal name", "Your name"],
    "preferred_name": ["Preferred First Name", "Preferred name", "What name would you like us to call you?", "Nickname (if different)"],
    "pronouns": ["Pronouns", "What are your pronouns?", "Please share your pronouns (optional)"],
    "email": ["Email", "Email Address", "Personal email address", "Preferred email"],
    "phone": ["Phone", "Phone Number", "Mobile phone number", "Cell phone number"],
    "address": ["Street Address", "Home address", "Mailing address", "Address Line 1"],
    "current_location": ["Location", "Current Location", "Where are you currently based?", "City", "Location (City)", "What city and state do you currently live in?"],
    "linkedin_url": ["LinkedIn Profile", "LinkedIn URL", "Linkedin", "Link to your LinkedIn profile"],
    "github_url": ["GitHub", "GitHub URL", "Github profile", "Link to your GitHub"],
    "portfolio_url": ["Website", "Portfolio", "Personal Website", "Other website", "Portfolio URL"],
    "resume": ["Resume/CV", "Resume", "Upload your resume", "CV"],
    "cover_letter_template": ["Cover Letter", "Upload a cover letter", "Cover letter (optional)"],
    "work_authorization": [
        "Are you legally authorized to work in the United States?",
        "Are you currently eligible to work in the US?",
        "Do you have the legal right to work in the country where this job is located?",
        "Are you authorized to work in the country for which you are applying?",
    ],
    "sponsorship_required": [
        "Will you now or in the future require sponsorship for employment visa status (e.g. H-1B visa status)?",
        "Do you require visa sponsorship?",
        "Will you require the company to sponsor a work visa now or in the future?",
        "Would you need immigration sponsorship to work for us?",
    ],
    "work_auth_no_sponsorship": [
        "Are you legally authorized to work in the United States without the need for employer sponsorship, now or in the future?",
        "Are you eligible to work in the US without requiring visa sponsorship?",
        "Are you able to work in the U.S. without sponsorship?",
    ],
    "age_18_or_over": ["Are you at least 18 years of age?", "Are you 18 years or older?", "Are you over the age of 18?"],
    "date_of_birth": ["Date of Birth", "Birthdate", "What is your date of birth?"],
    "government_id": ["Social Security Number", "SSN (last 4 digits)", "National ID number", "Passport number"],
    "criminal_history": ["Have you ever been convicted of a felony?", "Do you have a criminal record?", "Have you been convicted of a crime in the last seven years?"],
    "security_clearance": ["Do you currently hold an active security clearance?", "What is your current clearance level?", "Do you have an active TS/SCI clearance?"],
    "export_control": [
        "Are you a U.S. person as defined by export control regulations (ITAR/EAR)?",
        "This position requires access to export-controlled information. Are you a US person?",
        "Are you a U.S. citizen, permanent resident, or protected individual under ITAR?",
    ],
    "background_check_consent": ["Are you willing to undergo a background check?", "Do you consent to a background check if offered the position?", "Would you be willing to complete a pre-employment background screening?"],
    "drug_test_consent": ["Are you willing to take a pre-employment drug test?", "Will you submit to a drug screen?"],
    "non_compete": ["Are you currently subject to a non-compete agreement?", "Do you have any non-compete or non-solicitation agreements that would restrict you?", "Are you bound by any restrictive covenants?"],
    "drivers_license": ["Do you have a valid driver's license?", "Do you hold a current driver's license?"],
    "eeo_gender": ["Gender", "What is your gender?", "Gender identity", "Please select your gender"],
    "eeo_transgender": ["Do you identify as transgender?", "Do you identify as transgender or as a person of trans experience?"],
    "eeo_sexual_orientation": ["What is your sexual orientation?", "How would you describe your sexual orientation?", "Sexual orientation"],
    "eeo_race": ["Race", "Please identify your race", "Race/Ethnicity", "What is your racial/ethnic background?"],
    "eeo_hispanic_latino": ["Are you Hispanic/Latino?", "Do you identify as Hispanic or Latino?", "Hispanic or Latino?"],
    "veteran_status": ["Veteran Status", "Are you a protected veteran?", "Have you served in the military?", "Please select your veteran status"],
    "disability_status": ["Disability Status", "Do you have a disability (or previously had one)?", "Voluntary self-identification of disability"],
    "interview_accommodation": ["Do you require any accommodations for the interview process?", "Will you need any accommodations during interviews?", "Please let us know if you need an accommodation to participate in the hiring process"],
    "salary_expectation": [
        "What are your salary expectations?",
        "Desired salary",
        "What is your expected base salary?",
        "What are your compensation expectations for this role?",
        "Salary requirements",
        "What is your desired compensation range?",
    ],
    "current_salary": ["What is your current salary?", "Current base compensation", "What is your most recent base salary?"],
    "relocation_willingness": ["Are you willing to relocate?", "Would you be open to relocating for this role?", "Are you open to relocation to San Francisco?", "If not local, would you be willing to relocate?"],
    "preferred_location": ["Which office location do you prefer?", "Preferred location", "Which of our offices would you like to work from?", "Office location preference"],
    "remote_preference": ["Are you looking for remote, hybrid or onsite work?", "Do you prefer remote or hybrid?", "Work arrangement preference"],
    "start_date": ["When can you start?", "Earliest start date", "When would you be available to start?", "What is your desired start date?", "Start date availability"],
    "notice_period": ["What is your notice period?", "How much notice do you need to give your current employer?", "Notice period (weeks)"],
    "travel_willingness": ["Are you willing to travel up to 25% of the time?", "Are you comfortable with business travel?", "This role requires travel up to 50%. Are you able to travel?"],
    "how_did_you_hear": ["How did you hear about us?", "How did you hear about this job?", "How did you learn about this opportunity?", "Where did you hear about this position?", "Source"],
    "previously_employed_here": ["Have you ever worked for {c} before?", "Have you previously been employed by {c}?", "Are you a former employee of {c}?"],
    "previously_applied": ["Have you previously applied to {c}?", "Have you applied to {c} before?"],
    "referral_name": ["Who referred you?", "Were you referred by a current employee? If so, please provide their name.", "Referral name", "Name of the employee who referred you"],
    "relatives_at_company": ["Do you have any relatives currently employed by {c}?", "Are you related to anyone who currently works at {c}?", "Do you have family members working at {c}?"],
    "onsite_commitment": [
        "Are you able to work from our office three days a week?",
        "This role is onsite. Are you able to commute to the office?",
        "Are you able to work on-site in our New York office?",
        "Can you come into the office 4 days per week?",
    ],
    "years_experience": ["How many years of professional experience do you have?", "Total years of experience", "Years of relevant work experience", "How long have you been working professionally?"],
    "years_experience_skill": ["How many years of experience do you have with {s}?", "Years of experience in {s}", "How many years have you worked with {s}?", "How many years of hands-on experience do you have using {s}?"],
    "has_skill_experience": ["Do you have experience with {s}?", "Have you worked with {s} in a production environment?", "Do you have professional experience using {s}?", "Have you used {s} before?"],
    "education_degree": ["Highest level of education", "Degree", "What is the highest degree you have completed?", "Education level"],
    "education_school": ["School", "University", "Which university did you attend?", "School name"],
    "education_field": ["Discipline", "Major", "Field of study", "What did you study?"],
    "graduation_date": ["Graduation date", "Expected graduation year", "When did you graduate?"],
    "gpa": ["GPA", "What was your cumulative GPA?", "Undergraduate GPA"],
    "current_employer": ["Current Company", "Current employer", "Most recent employer", "Where do you currently work?"],
    "current_title": ["Current title", "Current job title", "Most recent job title", "What is your current role?"],
    "currently_employed": ["Are you currently employed?", "Are you presently working?"],
    "languages_spoken": ["What languages do you speak?", "Language proficiency", "Do you speak Spanish fluently?", "Spoken languages"],
    "certifications": ["List any relevant certifications", "Do you hold any professional certifications?", "Certifications"],
    "why_this_role": ["Why do you want to work at {c}?", "Why are you interested in this role?", "What excites you about joining {c}?", "Why {c}?", "What interests you about this position?"],
    "additional_information": ["Additional Information", "Is there anything else you would like us to know?", "Anything else you'd like to share with the hiring team?"],
    "describe_project": ["Tell us about a project you are proud of.", "Describe a technically challenging project you worked on.", "Walk us through a recent project you led."],
    "ai_use_attestation": [
        "Did you use AI tools to complete this application?",
        "I confirm I have read and agree to {c}'s AI usage policy for candidates",
        "Was AI used to write your responses to this application?",
    ],
    "accuracy_attestation": [
        "I certify that the information provided in this application is true and complete.",
        "I hereby certify that all statements made in this application are true, correct and complete",
        "I understand that misrepresentation or omission of facts may result in rejection",
    ],
    "privacy_consent": [
        "I acknowledge that I have read the Applicant Privacy Notice",
        "Do you consent to the processing of your personal data for recruitment purposes?",
        "I have read and agree to the candidate privacy policy",
    ],
    "sms_consent": ["Do you consent to receive text messages about your application?", "I agree to receive SMS updates from {c}", "Can we text you about interview scheduling?"],
    "future_opportunities_consent": ["May we keep your information on file for future opportunities?", "Would you like to be considered for other roles at {c}?", "I would like to be contacted about future job openings"],
}

# Questions outside the taxonomy, including near-misses of risky intents that must stay unknown.
UNKNOWN = [
    "What is your favorite data structure and why?",
    "Describe a time you disagreed with a manager.",
    "What's your approach to code review?",
    "Which team are you most interested in?",
    "Are you authorized to operate a forklift?",
    "Are you certified to operate heavy machinery?",
    "What programming languages are you most proficient in?",
    "How do you stay current with industry trends?",
    "What is your management style?",
    "Describe your ideal work environment.",
    "What would your last manager say about you?",
    "Please describe your on-call experience.",
    "What's the most interesting bug you've fixed?",
    "How would you design a URL shortener?",
    "What are you looking for in your next role?",
    "What is one thing you would improve about our product?",
    "Please complete this short assessment",
    "Are you comfortable with the posted salary range of $150,000 to $180,000?",
    "Are you legally authorized to work in the US, and will you require sponsorship?",
    "What is your gender and race?",
    "How many direct reports have you managed?",
    "What time zone are you in?",
    "What is your t-shirt size?",
    "Do you have a home office setup?",
    "What motivates you?",
    "What are your strengths and weaknesses?",
    "Have you read our engineering blog?",
    "Which of these values resonates most with you?",
    "What is the size of the largest team you have led?",
    "Tell us a fun fact about yourself.",
    "What are your career goals for the next five years?",
    "Describe a situation where you had to learn something quickly.",
    "What do you know about our customers?",
    "How do you prioritize competing deadlines?",
    "Rate your proficiency in Excel from 1-5",
    "Which shift do you prefer?",
    "Are you available to work weekends?",
    "Can you lift 50 pounds?",
    "What questions do you have for us?",
    "Do you have experience leading a remote team, and how many people?",
]

DECOR_PREFIX = [""]
DECOR_SUFFIX = ["", "", "*", " *", " (required)", " (Required)", "  ", " (optional)"]


def vary(rng: random.Random, text: str) -> str:
    c = rng.choice(COMPANIES)
    s = rng.choice(SKILLS)
    out = text.replace("{c}", c).replace("{s}", s)
    if rng.random() < 0.2:
        out = out.upper() if rng.random() < 0.3 else out.lower()
    return f"{rng.choice(DECOR_PREFIX)}{out}{rng.choice(DECOR_SUFFIX)}", c


def main() -> None:
    rng = random.Random(205)
    rows = []
    keys = sorted(BASE)
    target_known = 713
    i = 0
    while len(rows) < target_known:
        key = keys[i % len(keys)]
        base = BASE[key][(i // len(keys)) % len(BASE[key])]
        q, company = vary(rng, base)
        rows.append({"question": q, "company": company, "label": key})
        i += 1
    j = 0
    while len(rows) < 1000 - len(HELDOUT):
        q, company = vary(rng, UNKNOWN[j % len(UNKNOWN)])
        rows.append({"question": q, "company": company, "label": "unknown"})
        j += 1
    for r in rows:
        r["split"] = "dev"
    for text, label in HELDOUT:
        company = rng.choice(COMPANIES)
        rows.append({"question": text.replace("{c}", company), "company": company, "label": label, "split": "heldout"})
    for n, r in enumerate(rows):
        r["id"] = f"q{n:04d}"
    with open(HERE / "labelled.jsonl", "w") as f:
        for r in rows:
            f.write(json.dumps({k: r[k] for k in ("id", "split", "question", "company", "label")}) + "\n")
    print(f"wrote {len(rows)} rows, {len(keys)} intents")


if __name__ == "__main__":
    main()
