package cli

import (
	"fmt"
	"io"

	"github.com/spf13/cobra"

	"milli/internal/api"
)

func (a *app) versionCmd() *cobra.Command {
	return &cobra.Command{
		Use:   "version",
		Short: "Print the milli version",
		Args:  cobra.NoArgs,
		Run: func(cmd *cobra.Command, _ []string) {
			fmt.Fprintf(cmd.OutOrStdout(), "milli %s\n", a.about.Version)
		},
	}
}

func (a *app) aboutCmd() *cobra.Command {
	return &cobra.Command{
		Use:   "about",
		Short: "Who made milli, and how this copy was built",
		Args:  cobra.NoArgs,
		Run: func(cmd *cobra.Command, _ []string) {
			printAbout(cmd.OutOrStdout(), a.about)
		},
	}
}

func printAbout(w io.Writer, ab api.About) {
	fmt.Fprintf(w, "%s %s\n%s\n\n", ab.Name, ab.Version, ab.Description)
	fmt.Fprintf(w, "Build:    %s\n", builtLine(ab))
	fmt.Fprintf(w, "Author:   %s\n", ab.Author)
	fmt.Fprintf(w, "License:  %s\n", ab.License)
	fmt.Fprintf(w, "Website:  %s\n", ab.Homepage)
	fmt.Fprintf(w, "Issues:   %s\n", ab.Issues)
}

// builtLine: "Fedora COPR, from commit 1a2b3c4 (2026-12-09)".
func builtLine(ab api.About) string {
	s := ab.BuiltBy
	if ab.Commit != "" {
		s += ", from commit " + ab.Commit
	}
	if ab.Date != "" {
		s += " (" + ab.Date + ")"
	}
	return s
}
