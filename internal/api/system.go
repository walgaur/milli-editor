package api

// SystemStats is one sample of the machine Milli runs on: a "system" event of GET /events,
// sent while the page asks for them (system=1).
type SystemStats struct {
	Time   int64        `json:"time"` // Unix milliseconds
	CPU    CPUStats     `json:"cpu"`
	Memory MemoryStats  `json:"memory"`
	Folder *FolderStats `json:"folder"` // nil until first measured
}

// CPUStats is the machine's CPU use since the previous sample.
type CPUStats struct {
	Percent float64  `json:"percent"` // 0–100, all cores together
	Cores   int      `json:"cores"`   // logical cores
	Load1   *float64 `json:"load1"`   // 1-minute load average
}

// MemoryStats is the machine's memory (bytes). Used = Total - Available.
type MemoryStats struct {
	Total     uint64  `json:"total"`
	Used      uint64  `json:"used"`
	Available uint64  `json:"available"`
	Percent   float64 `json:"percent"`
}

// FolderStats is the size of the open folder: its files added up.
type FolderStats struct {
	Path  string `json:"path"`
	Bytes uint64 `json:"bytes"`
	Files int    `json:"files"`
	// Partial: the folder was too big to measure in time; Bytes and Files are a lower bound.
	Partial bool `json:"partial"`
}

// Font is an installed font family (GET /fonts).
type Font struct {
	Family    string `json:"family"`
	Monospace bool   `json:"monospace"`
}

// FontList is returned by GET /fonts (?refresh=1 looks for fonts again).
type FontList struct {
	Fonts []Font `json:"fonts"`
}
