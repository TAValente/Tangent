from __future__ import annotations


DEFAULT_USER_NAME = "default"

TRAIT_DIMENSIONS = [
    ("ownership_level", "Ownership Level", "How much accountable ownership the role appears to carry.", "role_shape", "low ownership", "high ownership"),
    ("ambiguity_tolerance", "Ambiguity Tolerance", "How much ambiguity, novelty, or undefined scope the role implies.", "work_style", "clear scope", "high ambiguity"),
    ("operating_vs_advisory", "Operating vs Advisory", "Whether the role is closer to direct operating ownership or advisory/support work.", "role_shape", "advisory", "operating"),
    ("strategy_vs_execution", "Strategy vs Execution", "Whether the role emphasizes strategic planning or executional delivery.", "work_type", "execution", "strategy"),
    ("company_stage", "Company Stage", "Rough signal of earlier-stage vs mature-company environment.", "company", "mature", "early stage"),
    ("prestige_signal", "Prestige Signal", "How much brand, market, or credential prestige the role appears to carry.", "company", "low prestige", "high prestige"),
    ("mission_orientation", "Mission Orientation", "How strongly the role appears connected to mission-driven work.", "company", "weak mission", "strong mission"),
    ("compensation_upside", "Compensation Upside", "How strong the role's compensation or upside signal appears.", "economics", "low upside", "high upside"),
    ("people_management", "People Management", "Whether the role likely involves managing people or teams.", "role_shape", "individual contributor", "people management"),
    ("technical_depth", "Technical Depth", "How much technical, data, product, or domain depth the role seems to require.", "work_type", "low technical depth", "high technical depth"),
    ("pace_intensity", "Pace / Intensity", "How intense, urgent, or high-output the working environment appears.", "work_style", "lower intensity", "high intensity"),
    ("work_life_balance", "Work-Life Balance", "How sustainable the role appears in terms of hours, urgency, travel, after-hours expectations, and always-on load.", "work_style", "less sustainable", "more sustainable"),
    ("autonomy", "Autonomy", "How much independent decision-making the role likely offers.", "work_style", "low autonomy", "high autonomy"),
    ("role_scope", "Role Scope", "How broad the role's mandate appears.", "role_shape", "narrow scope", "broad scope"),
    ("career_legibility", "Career Legibility", "How legible or explainable the role is as a next career move.", "career", "less legible", "highly legible"),
    ("proximity_to_decision_making", "Proximity to Decision Making", "How close the role appears to senior decisions, executives, or company direction.", "role_shape", "far from decisions", "near decisions"),
    ("domain_interest", "Domain Interest", "How likely the domain or industry is to be intrinsically interesting.", "domain", "low domain pull", "high domain pull"),
    ("attainability_signal", "Attainability Signal", "How attainable the role appears based on seniority, specificity, and requirements.", "career", "less attainable", "more attainable"),
]

REACTION_TAGS = [
    ("high_ownership", "High ownership", "Role appears to offer meaningful ownership.", "positive"),
    ("exciting_mission", "Exciting mission", "Mission or domain feels compelling.", "positive"),
    ("strong_upside", "Strong upside", "Role appears to offer strong compensation, equity, growth, or career upside.", "positive"),
    ("strategic_scope", "Strategic scope", "Role has meaningful strategic mandate.", "positive"),
    ("operating_role", "Operating role", "Role seems close to operating work.", "positive"),
    ("good_company_stage", "Good company stage", "Company stage feels attractive.", "positive"),
    ("high_autonomy", "High autonomy", "Role appears to offer autonomy.", "positive"),
    ("credible_next_step", "Credible next step", "Role feels like a plausible next move.", "positive"),
    ("aspirational_but_interesting", "Aspirational but interesting", "Role stretches the user but remains attractive.", "positive"),
    ("strong_compensation", "Strong compensation", "Compensation signal is strong.", "positive"),
    ("too_corporate", "Too corporate", "Role or company feels too corporate.", "negative"),
    ("too_narrow", "Too narrow", "Role scope feels too narrow.", "negative"),
    ("too_advisory", "Too advisory", "Role feels too advisory or consultative.", "negative"),
    ("too_execution_heavy", "Too execution heavy", "Role feels too execution-heavy.", "negative"),
    ("too_ambiguous", "Too ambiguous", "Role seems too ambiguous.", "negative"),
    ("too_specialized", "Too specialized", "Role requires too much specialization.", "negative"),
    ("too_managerial", "Too managerial", "Role seems too people-management heavy.", "negative"),
    ("low_ownership", "Low ownership", "Role appears to lack ownership.", "negative"),
    ("weak_mission_fit", "Weak mission fit", "Mission or domain does not resonate.", "negative"),
    ("not_attainable", "Not attainable", "Role feels unrealistic or poorly matched.", "negative"),
    ("boring", "Boring", "Role does not feel energizing.", "negative"),
    ("unclear_role", "Unclear role", "Role is hard to understand.", "negative"),
    ("bad_location", "Bad location", "Location or work mode is a poor fit.", "negative"),
    ("comp_unclear", "Comp unclear", "Compensation is missing or unclear.", "negative"),
    ("low_trust_listing", "Low trust listing", "Listing quality reduces trust.", "negative"),
]

VALID_VERDICTS = {"skip", "save", "pursue", "hide_similar", "unsure"}
