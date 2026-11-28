package cli

import (
	"bufio"
	"fmt"
	"strings"
	"text/tabwriter"
	"time"

	"github.com/spf13/cobra"

	"milli/internal/toolchain"
)

func (a *app) langCmd() *cobra.Command {
	cmd := &cobra.Command{
		Use:   "lang",
		Short: "List languages and install toolchains",
	}
	cmd.AddCommand(a.langListCmd(), a.langInstallCmd())
	return cmd
}

func (a *app) langListCmd() *cobra.Command {
	return &cobra.Command{
		Use:   "list",
		Short: "Show every language with its toolchain status",
		Args:  cobra.NoArgs,
		RunE: func(cmd *cobra.Command, _ []string) error {
			catalog := toolchain.NewCatalog(a.langs, toolchain.NewDetector(time.Minute))
			tw := tabwriter.NewWriter(cmd.OutOrStdout(), 0, 4, 2, ' ', 0)
			fmt.Fprintln(tw, "ID\tNAME\tSTATUS\tVERSION")
			for _, l := range catalog.List(cmd.Context()) {
				status, version := "missing", "-"
				if l.Available {
					status, version = "installed", l.Version
				}
				fmt.Fprintf(tw, "%s\t%s\t%s\t%s\n", l.ID, l.Name, status, version)
			}
			return tw.Flush()
		},
	}
}

func (a *app) langInstallCmd() *cobra.Command {
	var yes bool
	cmd := &cobra.Command{
		Use:   "install <id>",
		Short: "Install a language toolchain with the system package manager",
		Args:  cobra.ExactArgs(1),
		ValidArgsFunction: func(*cobra.Command, []string, string) ([]string, cobra.ShellCompDirective) {
			var ids []string
			for _, d := range a.langs.All() {
				ids = append(ids, d.ID)
			}
			return ids, cobra.ShellCompDirectiveNoFileComp
		},
		RunE: func(cmd *cobra.Command, args []string) error {
			def, ok := a.langs.Get(args[0])
			if !ok {
				return fmt.Errorf("unknown language %q (see `milli lang list`)", args[0])
			}
			out := cmd.OutOrStdout()
			if st := toolchain.NewDetector(time.Minute).Detect(cmd.Context(), def); st.Available {
				fmt.Fprintf(out, "%s is already installed: %s\n", def.Name, st.Version)
				return nil
			}
			plan, err := toolchain.NewPlanner().Plan(def)
			if err != nil {
				return err
			}
			fmt.Fprintf(out, "This will run:\n\n  %s\n\n", strings.Join(plan.Command, " "))
			if !yes && !confirm(cmd, "Proceed? [y/N] ") {
				fmt.Fprintln(out, "Cancelled.")
				return nil
			}
			if err := toolchain.Execute(plan); err != nil {
				return err
			}
			fmt.Fprintf(out, "\nDone. Check with: milli lang list\n")
			return nil
		},
	}
	cmd.Flags().BoolVarP(&yes, "yes", "y", false, "do not ask for confirmation")
	return cmd
}

func confirm(cmd *cobra.Command, prompt string) bool {
	fmt.Fprint(cmd.OutOrStdout(), prompt)
	line, _ := bufio.NewReader(cmd.InOrStdin()).ReadString('\n')
	switch strings.ToLower(strings.TrimSpace(line)) {
	case "y", "yes":
		return true
	}
	return false
}
