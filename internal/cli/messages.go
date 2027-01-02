package cli

import (
	"fmt"
	"net"
	"regexp"
	"strconv"

	"milli/internal/address"
	"milli/internal/instance"
)

// releaseTag is a release's version ("v0.0.8", "v0.0.8-rc.1"), as tagged in the repository.
var releaseTag = regexp.MustCompile(`^v\d+\.\d+\.\d+(-[0-9A-Za-z.]+)?$`)

// guideURL links a section of the guide as it is for the version running: a release's own
// tag (so it describes what this Milli does), or mainline for a build from source.
func guideURL(version, section string) string {
	ref := "mainline"
	if releaseTag.MatchString(version) {
		ref = version
	}
	return "https://github.com/walgaur/milli-editor/blob/" + ref + "/docs/guide.md#" + section
}

// printStartup prints the version and the link(s) to open, and what to know when Milli can be reached from
// other machines: a warning without a password, and that plain HTTP can be read on the
// network.
func printStartup(at instance.Address, hasPassword bool, version string) {
	links := at.Links()
	start := "milli " + version + " running at"
	fmt.Printf("%s %s\n", start, links[0])
	for _, l := range links[1:] {
		fmt.Printf("%*s %s\n", len(start), "or", l)
	}
	if address.IsLocal(at.Host) {
		if !hasPassword && at.Public != nil {
			fmt.Println("Milli has no password: anyone who can open " + at.Public.String() + " can use it.")
			fmt.Println("Set one with `milli password set`.")
		}
		return
	}
	if ip := net.ParseIP(at.Host); ip != nil && ip.IsUnspecified() && at.Public == nil {
		fmt.Println("On a cloud server, use its public IP or domain in place of these addresses,")
		fmt.Printf("and allow port %d in its firewall.\n", at.Port)
	}
	if !hasPassword {
		fmt.Println()
		fmt.Printf("Warning: Milli has no password and listens on every network: anyone who can reach\n")
		fmt.Printf("port %d can use it. Set one with `milli password set`.\n", at.Port)
	}
	if at.Public == nil || at.Public.Scheme != "https" {
		fmt.Println("Over plain HTTP, what you type (the password too) can be read on the network. For HTTPS,")
		fmt.Println("put a reverse proxy in front: " + guideURL(version, "remote-access"))
	}
}

// alreadyRunning explains that this user's milli is running and how to reach or stop it.
func alreadyRunning(r *instance.RunningError) error {
	where := "Run `milli url` for its link."
	if r.Info.Port != 0 {
		public, _ := address.ParsePublicURL(r.Info.PublicURL)
		at := instance.Address{Host: r.Info.Host, Port: r.Info.Port, Public: public}
		where = "Its link: " + at.Links()[0]
	}
	//lint:ignore ST1005 printed to the terminal as a whole message
	return fmt.Errorf("%w\n%s\nTo start a new one, stop it first: Ctrl+C in its terminal, or `milli service stop`.",
		r, where)
}

// portInUse explains that another program has the port (at busy, an address with the port)
// and how to choose another one.
func portInUse(host string, port int, busy string) error {
	other := "<port>"
	if p := address.FreePort(host, port); p != 0 {
		other = strconv.Itoa(p)
	}
	return fmt.Errorf("port %d is already in use by another program, at %s.\n"+
		"Start milli on another port:  milli serve --port %s\n"+
		"To always use that port:      milli config set port %s",
		port, busy, other, other)
}

// notLocalAddress explains a --host that isn't an address of this machine.
func notLocalAddress(host string) error {
	return fmt.Errorf("can't listen on %s: it isn't an address of this machine.\n"+
		"To accept connections on every address (e.g. a cloud server's public IP), use --host 0.0.0.0", host)
}
